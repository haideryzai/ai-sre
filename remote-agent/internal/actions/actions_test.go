package actions

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunRejectsActionsOutsideAllowlist(t *testing.T) {
	r := NewRegistry([]string{"/var/log/*.log"})
	for _, action := range []string{"shell", "restart_nginx", "kill_process", ""} {
		if _, err := r.Run(context.Background(), action, map[string]any{"cmd": "rm -rf /"}, nil); err == nil {
			t.Fatalf("action %q should have been rejected", action)
		}
	}
}

func TestGetProcessesReturnsSelf(t *testing.T) {
	r := NewRegistry(nil)
	var chunks []string
	out, err := r.Run(context.Background(), "get_processes",
		map[string]any{"limit": float64(200), "sort": "mem"},
		func(c string) { chunks = append(chunks, c) })
	if err != nil {
		t.Fatal(err)
	}
	result := out.(map[string]any)
	procs := result["processes"].([]processInfo)
	if len(procs) == 0 {
		t.Fatal("expected at least one process")
	}
	found := false
	for _, p := range procs {
		if p.PID == os.Getpid() {
			found = true
			if p.RSSKB == 0 {
				t.Error("own process reported zero RSS")
			}
		}
	}
	if !found {
		t.Errorf("own pid %d missing from %d processes", os.Getpid(), len(procs))
	}
	if len(chunks) == 0 {
		t.Error("expected streamed chunk output")
	}
}

func TestTailLogsHonoursAllowlistAndLineLimit(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.log")
	var b strings.Builder
	for i := 0; i < 500; i++ {
		fmt.Fprintf(&b, "line %d\n", i)
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	r := NewRegistry([]string{filepath.Join(dir, "*.log")})

	out, err := r.Run(context.Background(), "tail_logs", map[string]any{"path": path, "lines": float64(10)}, nil)
	if err != nil {
		t.Fatal(err)
	}
	lines := out.(map[string]any)["lines"].([]string)
	if len(lines) != 10 || lines[9] != "line 499" {
		t.Fatalf("unexpected tail: %v", lines)
	}

	out, err = r.Run(context.Background(), "tail_logs", map[string]any{"path": path, "grep": "line 42"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// "line 42" also matches line 420..429 — substring semantics, like grep.
	if got := out.(map[string]any)["count"].(int); got != 11 {
		t.Fatalf("grep matched %d lines, want 11", got)
	}

	outside := filepath.Join(dir, "secret.txt")
	if err := os.WriteFile(outside, []byte("nope\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Run(context.Background(), "tail_logs", map[string]any{"path": outside}, nil); err == nil {
		t.Fatal("path outside the allowlist should be refused")
	}
	if _, err := r.Run(context.Background(), "tail_logs", map[string]any{"path": "../../etc/shadow"}, nil); err == nil {
		t.Fatal("relative path should be refused")
	}
}
