// Package logship follows the operator-configured log files and pushes new
// lines to Loki (docs/ARCHITECTURE.md §5.1). Shipping is best-effort: a Loki outage must
// never take down the command channel, so failures are logged and dropped.
package logship

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const (
	pollInterval  = time.Second
	flushInterval = 2 * time.Second
	maxBatch      = 500
	maxLineBytes  = 64 * 1024
	queueSize     = 4096
)

type entry struct {
	path string
	ts   time.Time
	line string
}

// Shipper tails files and forwards their lines to Loki.
type Shipper struct {
	LokiURL  string
	ServerID string
	Hostname string
	Paths    []string
	Log      *slog.Logger

	http  *http.Client
	queue chan entry
}

func New(lokiURL, serverID, hostname string, paths []string, log *slog.Logger) *Shipper {
	return &Shipper{
		LokiURL: lokiURL, ServerID: serverID, Hostname: hostname, Paths: paths, Log: log,
		http:  &http.Client{Timeout: 10 * time.Second},
		queue: make(chan entry, queueSize),
	}
}

// Run discovers matching files, follows each one, and flushes batches until
// ctx is cancelled.
func (s *Shipper) Run(ctx context.Context) {
	if s.LokiURL == "" {
		s.Log.Info("log shipping disabled (no Loki URL)")
		return
	}
	go s.discover(ctx)
	s.flushLoop(ctx)
}

// discover rescans the configured globs so files created after startup (or
// recreated by logrotate under a new name) get picked up.
func (s *Shipper) discover(ctx context.Context) {
	followed := map[string]bool{}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		for _, pattern := range s.Paths {
			matches, err := filepath.Glob(pattern)
			if err != nil {
				s.Log.Warn("bad log path pattern", "pattern", pattern, "err", err)
				continue
			}
			for _, path := range matches {
				if followed[path] {
					continue
				}
				if info, err := os.Stat(path); err != nil || info.IsDir() {
					continue
				}
				followed[path] = true
				s.Log.Info("following log file", "path", path)
				go s.follow(ctx, path)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// follow tails one file from its current end, handling truncation and rotation
// in place (size shrinking below the read offset).
func (s *Shipper) follow(ctx context.Context, path string) {
	var offset int64
	if info, err := os.Stat(path); err == nil {
		offset = info.Size() // start at the tail; don't replay history
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(pollInterval):
		}
		info, err := os.Stat(path)
		if err != nil {
			continue // rotated away; discover() will re-follow when it returns
		}
		if info.Size() < offset {
			offset = 0 // truncated or replaced
		}
		if info.Size() == offset {
			continue
		}
		n, err := s.readFrom(path, offset)
		if err != nil {
			s.Log.Warn("log read failed", "path", path, "err", err)
			continue
		}
		offset += n
	}
}

// readFrom reads whole lines starting at offset and returns how many bytes were
// consumed, leaving any trailing partial line for the next poll.
func (s *Shipper) readFrom(path string, offset int64) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	var consumed int64
	reader := bufio.NewReaderSize(f, maxLineBytes)
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			return consumed, nil // partial line: re-read it next time
		}
		if err != nil {
			return consumed, err
		}
		consumed += int64(len(line))
		s.enqueue(entry{path: path, ts: time.Now(), line: string(bytes.TrimRight(line, "\r\n"))})
	}
}

func (s *Shipper) enqueue(e entry) {
	select {
	case s.queue <- e:
	default:
		// Backpressure: drop rather than grow unboundedly on a log storm.
	}
}

func (s *Shipper) flushLoop(ctx context.Context) {
	ticker := time.NewTicker(flushInterval)
	defer ticker.Stop()
	batch := make([]entry, 0, maxBatch)
	for {
		select {
		case <-ctx.Done():
			s.push(context.Background(), batch)
			return
		case e := <-s.queue:
			batch = append(batch, e)
			if len(batch) >= maxBatch {
				s.push(ctx, batch)
				batch = batch[:0]
			}
		case <-ticker.C:
			if len(batch) > 0 {
				s.push(ctx, batch)
				batch = batch[:0]
			}
		}
	}
}

// push sends one batch, grouped into a Loki stream per source file.
func (s *Shipper) push(ctx context.Context, batch []entry) {
	if len(batch) == 0 {
		return
	}
	type stream struct {
		Stream map[string]string `json:"stream"`
		Values [][2]string       `json:"values"`
	}
	byPath := map[string]*stream{}
	for _, e := range batch {
		st, ok := byPath[e.path]
		if !ok {
			st = &stream{Stream: map[string]string{
				"job":       "remote-agent",
				"server_id": s.ServerID,
				"host":      s.Hostname,
				"filename":  e.path,
			}}
			byPath[e.path] = st
		}
		st.Values = append(st.Values, [2]string{strconv.FormatInt(e.ts.UnixNano(), 10), e.line})
	}
	payload := struct {
		Streams []*stream `json:"streams"`
	}{}
	for _, st := range byPath {
		payload.Streams = append(payload.Streams, st)
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		s.Log.Warn("loki encode failed", "err", err)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.LokiURL+"/loki/api/v1/push", bytes.NewReader(raw))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.http.Do(req)
	if err != nil {
		s.Log.Warn("loki push failed", "err", err, "lines", len(batch))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		s.Log.Warn("loki rejected batch", "status", resp.StatusCode, "body", fmt.Sprintf("%s", bytes.TrimSpace(body)))
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
}
