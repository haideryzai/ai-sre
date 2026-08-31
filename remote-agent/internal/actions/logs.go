package actions

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// maxTailBytes bounds how far back tail_logs will read, so a request against a
// multi-gigabyte log can never blow up the agent's memory.
const maxTailBytes = 4 << 20 // 4 MiB

// tailLogsHandler closes over the operator-configured path allowlist. A request
// for any path outside those patterns is refused — the action name alone does
// not grant arbitrary file reads.
func tailLogsHandler(allowed []string) Handler {
	return func(ctx context.Context, args map[string]any, emit Emit) (any, error) {
		path := argString(args, "path", "")
		if path == "" {
			return nil, fmt.Errorf("tail_logs requires a 'path' arg; allowed: %s", strings.Join(allowed, ", "))
		}
		resolved, err := resolveAllowed(path, allowed)
		if err != nil {
			return nil, err
		}
		n := argInt(args, "lines", 100, 5000)
		grep := argString(args, "grep", "")

		// Filter first, then keep the last n survivors — same semantics as
		// `grep PATTERN file | tail -n N`.
		lines, truncated, err := tailFile(resolved)
		if err != nil {
			return nil, err
		}
		if grep != "" {
			filtered := lines[:0]
			for _, l := range lines {
				if strings.Contains(l, grep) {
					filtered = append(filtered, l)
				}
			}
			lines = filtered
		}
		if len(lines) > n {
			lines = lines[len(lines)-n:]
			truncated = true
		}

		if emit != nil {
			// Stream in batches so the backend sees output before the result.
			const batch = 50
			for i := 0; i < len(lines); i += batch {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				end := min(i+batch, len(lines))
				emit(strings.Join(lines[i:end], "\n") + "\n")
			}
		}
		return map[string]any{
			"path":      resolved,
			"lines":     lines,
			"count":     len(lines),
			"grep":      grep,
			"truncated": truncated,
		}, nil
	}
}

// resolveAllowed cleans the requested path and checks it against the allowlist
// patterns. Patterns are matched after symlink resolution, so a symlink inside
// an allowed directory cannot be used to escape it.
func resolveAllowed(path string, allowed []string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("path must be absolute: %q", path)
	}
	clean := filepath.Clean(path)
	if real, err := filepath.EvalSymlinks(clean); err == nil {
		clean = real
	}
	for _, pattern := range allowed {
		if ok, _ := filepath.Match(pattern, clean); ok {
			return clean, nil
		}
		// A directory pattern allows the files directly beneath it.
		if info, err := os.Stat(pattern); err == nil && info.IsDir() {
			if ok, _ := filepath.Match(filepath.Join(pattern, "*"), clean); ok {
				return clean, nil
			}
		}
	}
	return "", fmt.Errorf("path %q is not in this agent's log allowlist (%s)", clean, strings.Join(allowed, ", "))
}

// tailFile returns the lines in the trailing maxTailBytes window of a file,
// reporting whether older content was skipped.
func tailFile(path string) ([]string, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	size := info.Size()
	readFrom := int64(0)
	truncated := false
	if size > maxTailBytes {
		readFrom = size - maxTailBytes
		truncated = true
	}
	if _, err := f.Seek(readFrom, io.SeekStart); err != nil {
		return nil, false, err
	}
	buf, err := io.ReadAll(f)
	if err != nil {
		return nil, false, err
	}
	if readFrom > 0 {
		// Drop the partial first line produced by seeking mid-file.
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			buf = buf[i+1:]
		}
	}

	var lines []string
	sc := bufio.NewScanner(bytes.NewReader(buf))
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		lines = append(lines, sc.Text())
	}
	if err := sc.Err(); err != nil {
		return nil, truncated, err
	}
	return lines, truncated, nil
}
