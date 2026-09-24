package actions

import (
	"context"
	"fmt"
	"os"
	"strings"
	"syscall"
	"time"
)

// Processes that must never be signalled by a remediation, whatever the
// proposal says. init owns the boot, and killing the agent would sever the
// channel that reports the result.
var protectedNames = map[string]bool{
	"systemd":     true,
	"init":        true,
	"aiops-agent": true,
	"dockerd":     true,
	"containerd":  true,
	"sshd":        true,
}

// killWait is how long a process is given to exit after SIGTERM before the
// action reports it as still running. There is no automatic SIGKILL: escalating
// is a second, separately-approved decision.
const killWait = 5 * time.Second

// killProcessHandler sends SIGTERM to one pid.
//
//	pid   int    (required)
//	name  string (optional; if set it must match the process, as a guard
//	              against a stale pid that has since been reused)
//	force bool   (SIGKILL instead of SIGTERM)
func killProcess(ctx context.Context, args map[string]any, emit Emit) (any, error) {
	pid := argInt(args, "pid", 0, 1<<22)
	if pid <= 1 {
		return nil, fmt.Errorf("kill_process requires a 'pid' greater than 1")
	}
	if pid == os.Getpid() || pid == os.Getppid() {
		return nil, fmt.Errorf("refusing to signal the agent's own process")
	}

	proc, err := readProcStat(pid)
	if err != nil {
		return nil, fmt.Errorf("pid %d is not running", pid)
	}
	if protectedNames[proc.name] {
		return nil, fmt.Errorf("refusing to signal protected process %q (pid %d)", proc.name, pid)
	}
	// A pid is only meaningful together with what it was when the proposal was
	// written; pids get recycled fast on a busy box.
	if expected := argString(args, "name", ""); expected != "" {
		if !strings.Contains(proc.name, expected) && !strings.Contains(proc.cmd, expected) {
			return nil, fmt.Errorf("pid %d is %q, not %q — refusing (the pid was probably reused)", pid, proc.name, expected)
		}
	}

	signal := syscall.SIGTERM
	signalName := "SIGTERM"
	if force, _ := args["force"].(bool); force {
		signal = syscall.SIGKILL
		signalName = "SIGKILL"
	}
	if emit != nil {
		emit(fmt.Sprintf("sending %s to %d (%s)\n", signalName, pid, proc.name))
	}
	if err := syscall.Kill(pid, signal); err != nil {
		return nil, fmt.Errorf("could not signal pid %d: %w", pid, err)
	}

	exited := waitForExit(ctx, pid)
	return map[string]any{
		"pid":    pid,
		"name":   proc.name,
		"signal": signalName,
		"exited": exited,
	}, nil
}

func waitForExit(ctx context.Context, pid int) bool {
	deadline := time.Now().Add(killWait)
	for time.Now().Before(deadline) {
		if _, err := readProcStat(pid); err != nil {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(200 * time.Millisecond):
		}
	}
	_, err := readProcStat(pid)
	return err != nil
}
