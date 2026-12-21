// Package channel holds the outbound WebSocket command channel to the backend
// (docs/ARCHITECTURE.md §5.1). The connection is always agent -> backend, so a monitored
// server never needs an inbound port.
package channel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"github.com/aiops/remote-agent/internal/actions"
)

// Frame shapes mirror shared/src/index.ts (CommandFrame / ResultFrame).
type commandFrame struct {
	Type   string         `json:"type"`
	ID     string         `json:"id"`
	Action string         `json:"action"`
	Args   map[string]any `json:"args"`
}

type outFrame struct {
	Type    string `json:"type"`
	ID      string `json:"id,omitempty"`
	Data    any    `json:"data,omitempty"`
	OK      *bool  `json:"ok,omitempty"`
	Message string `json:"message,omitempty"`
}

const (
	pingInterval    = 30 * time.Second
	writeTimeout    = 10 * time.Second
	readTimeout     = 90 * time.Second
	commandTimeout  = 25 * time.Second // stay under the backend's 30s dispatch timeout
	maxBackoff      = 60 * time.Second
	initialBackoff  = time.Second
	maxMessageBytes = 1 << 20
)

// TokenFunc supplies a scoped agent JWT. force=true means the cached token was
// rejected and must be refreshed from durable credentials.
type TokenFunc func(ctx context.Context, force bool) (string, error)

// Client runs the command channel: connect, authenticate, serve commands,
// reconnect with backoff.
type Client struct {
	URLFor   func(token string) string
	Token    TokenFunc
	Registry *actions.Registry
	Log      *slog.Logger

	conn    *websocket.Conn
	writeCh chan outFrame
}

// Run blocks until ctx is cancelled, reconnecting on any transport failure.
func (c *Client) Run(ctx context.Context) error {
	backoff := initialBackoff
	for {
		if err := ctx.Err(); err != nil {
			return nil
		}
		err := c.session(ctx)
		switch {
		case ctx.Err() != nil:
			return nil
		case err != nil:
			c.Log.Warn("command channel dropped", "err", err, "retry_in", backoff.Round(time.Second))
		default:
			c.Log.Info("command channel closed by backend", "retry_in", backoff.Round(time.Second))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(jitter(backoff)):
		}
		if err == nil {
			backoff = initialBackoff // a clean close is not an outage
		} else {
			backoff = min(backoff*2, maxBackoff)
		}
	}
}

// session holds one connection for its whole lifetime.
func (c *Client) session(ctx context.Context) error {
	token, err := c.Token(ctx, false)
	if err != nil {
		return fmt.Errorf("token: %w", err)
	}
	conn, resp, err := websocket.DefaultDialer.DialContext(ctx, c.URLFor(token), nil)
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			// The JWT expired or was revoked: force a refresh before the next try.
			if _, rerr := c.Token(ctx, true); rerr != nil {
				return fmt.Errorf("refresh after 401: %w", rerr)
			}
			return errors.New("agent JWT rejected; refreshed for next attempt")
		}
		return err
	}
	defer conn.Close()

	c.conn = conn
	c.writeCh = make(chan outFrame, 64)
	conn.SetReadLimit(maxMessageBytes)
	_ = conn.SetReadDeadline(time.Now().Add(readTimeout))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(readTimeout))
	})
	c.Log.Info("command channel connected", "actions", c.Registry.Names())

	sessionCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	writerDone := make(chan error, 1)
	go func() { writerDone <- c.writer(sessionCtx) }()

	readErr := c.reader(sessionCtx)
	cancel()
	<-writerDone
	return readErr
}

// reader consumes frames until the socket fails. Each command is handled in its
// own goroutine so a slow action cannot stall the channel.
func (c *Client) reader(ctx context.Context) error {
	for {
		_, raw, err := c.conn.ReadMessage()
		if err != nil {
			return err
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(readTimeout))

		var frame commandFrame
		if err := json.Unmarshal(raw, &frame); err != nil {
			c.Log.Warn("unparseable frame from backend")
			continue
		}
		switch frame.Type {
		case "command":
			go c.handle(ctx, frame)
		case "pong", "ping":
			// keepalive bookkeeping only
		default:
			c.Log.Warn("unknown frame type", "type", frame.Type)
		}
	}
}

// writer owns the socket's write side; gorilla forbids concurrent writes.
func (c *Client) writer(ctx context.Context) error {
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
			_ = c.conn.WriteMessage(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, "shutting down"))
			return nil
		case f := <-c.writeCh:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
			if err := c.conn.WriteJSON(f); err != nil {
				return err
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
			// Application-level ping (the backend answers with a pong frame) plus
			// a protocol ping to keep intermediaries from idling the socket out.
			if err := c.conn.WriteJSON(outFrame{Type: "ping"}); err != nil {
				return err
			}
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return err
			}
		}
	}
}

// handle runs one allowlisted action and reports chunk/result/error frames.
func (c *Client) handle(ctx context.Context, frame commandFrame) {
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()

	started := time.Now()
	emit := func(chunk string) { c.send(outFrame{Type: "chunk", ID: frame.ID, Data: chunk}) }
	data, err := c.Registry.Run(ctx, frame.Action, frame.Args, emit)
	if err != nil {
		c.Log.Warn("action failed", "action", frame.Action, "id", frame.ID, "err", err)
		c.send(outFrame{Type: "error", ID: frame.ID, Message: err.Error()})
		return
	}
	ok := true
	c.Log.Info("action completed", "action", frame.Action, "id", frame.ID, "ms", time.Since(started).Milliseconds())
	c.send(outFrame{Type: "result", ID: frame.ID, OK: &ok, Data: data})
}

func (c *Client) send(f outFrame) {
	select {
	case c.writeCh <- f:
	default:
		c.Log.Warn("write queue full; dropping frame", "type", f.Type, "id", f.ID)
	}
}

// jitter spreads reconnect storms when many agents lose the backend at once.
func jitter(d time.Duration) time.Duration {
	return d/2 + time.Duration(rand.Int63n(int64(d/2)+1))
}
