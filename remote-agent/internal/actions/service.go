package actions

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// unitAllowlist is the set of systemd units this action may touch. restart_nginx
// is a named action rather than a generic "restart any unit" for exactly this
// reason: the protocol cannot express restarting sshd or stopping the firewall.
var unitAllowlist = map[string]string{
	"restart_nginx": "nginx",
}

const serviceCommandTimeout = 45 * time.Second

// restartNginxHandler restarts nginx through systemd. The binary and its
// arguments are fixed here — nothing from the command frame reaches the
// command line, so there is no argument to inject into.
func restartNginxHandler(action string) Handler {
	unit := unitAllowlist[action]
	return func(ctx context.Context, args map[string]any, emit Emit) (any, error) {
		if unit == "" {
			return nil, fmt.Errorf("no unit is mapped to %q", action)
		}
		graceful := argString(args, "mode", "restart")
		verb := "restart"
		if graceful == "reload" {
			// A reload re-reads the config without dropping connections; worth
			// supporting because it is the less invasive of the two.
			verb = "reload"
		}

		before := unitState(ctx, unit)
		if emit != nil {
			emit(fmt.Sprintf("systemctl %s %s (was %s)\n", verb, unit, before))
		}
		out, err := runFixed(ctx, emit, "systemctl", verb, unit)
		if err != nil {
			return nil, fmt.Errorf("%s %s failed: %w: %s", verb, unit, err, out)
		}
		return map[string]any{
			"unit":         unit,
			"mode":         verb,
			"state_before": before,
			"state_after":  unitState(ctx, unit),
		}, nil
	}
}

func unitState(ctx context.Context, unit string) string {
	out, err := runFixed(ctx, nil, "systemctl", "is-active", unit)
	if err != nil && out == "" {
		return "unknown"
	}
	return strings.TrimSpace(out)
}

// runFixed executes a command whose name and arguments are compile-time
// constants or allowlisted values. It never uses a shell.
func runFixed(ctx context.Context, emit Emit, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, serviceCommandTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, name, args...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	out := strings.TrimSpace(buf.String())
	if emit != nil && out != "" {
		emit(out + "\n")
	}
	return out, err
}
