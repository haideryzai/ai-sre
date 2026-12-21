package actions

import (
	"context"
	"strings"
	"testing"
	"time"
)

func registryWith(h Handler, opts Options) *Registry {
	r := New(opts)
	r.handlers["probe"] = h
	return r
}

func TestRunEnforcesTimeout(t *testing.T) {
	r := registryWith(func(ctx context.Context, _ map[string]any, _ Emit) (any, error) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(5 * time.Second):
			return "finished", nil
		}
	}, Options{ReadOnly: true, RunTimeout: 50 * time.Millisecond})

	start := time.Now()
	if _, err := r.Run(context.Background(), "probe", nil, nil); err == nil {
		t.Fatal("expected the action to be cancelled by the run timeout")
	}
	if time.Since(start) > time.Second {
		t.Fatalf("timeout not enforced promptly: %s", time.Since(start))
	}
}

func TestRunCapsStreamedOutput(t *testing.T) {
	r := registryWith(func(_ context.Context, _ map[string]any, emit Emit) (any, error) {
		for i := 0; i < 100; i++ {
			emit(strings.Repeat("x", 100))
		}
		return "ok", nil
	}, Options{ReadOnly: true, MaxOutputBytes: 1000})

	var got strings.Builder
	if _, err := r.Run(context.Background(), "probe", nil, func(c string) { got.WriteString(c) }); err != nil {
		t.Fatal(err)
	}
	out := got.String()
	if !strings.Contains(out, "[output truncated]") {
		t.Fatal("expected a truncation notice")
	}
	if len(out) > 1000+len("\n[output truncated]\n") {
		t.Fatalf("output not capped: %d bytes", len(out))
	}
	if strings.Count(out, "[output truncated]") != 1 {
		t.Fatal("truncation notice should be emitted once")
	}
}

func TestMutatingActionsAbsentWhenReadOnly(t *testing.T) {
	r := New(Options{ReadOnly: true})
	for _, a := range []string{"restart_container", "restart_nginx", "clear_temp_files", "kill_process", "scale_service"} {
		if _, err := r.Run(context.Background(), a, nil, nil); err == nil {
			t.Errorf("%s must not be runnable on a read-only agent", a)
		}
	}
}
