// Package actions implements the agent's fixed action allowlist (docs/ARCHITECTURE.md §5.3).
//
// The protocol carries structured action names and typed args only. There is no
// "run arbitrary shell" handler and no way to register one at runtime: an
// action that is not in this map is rejected before any code runs. This build
// ships read-only actions; mutating actions arrive in Phase 3 and still require
// a backend-side proposal + human approval before they are ever dispatched.
package actions

import (
	"context"
	"fmt"
	"time"
)

const (
	// defaultRunTimeout caps any single action, whatever its handler does.
	defaultRunTimeout = 90 * time.Second
	// defaultMaxOutput caps the streamed output of any single action.
	defaultMaxOutput = 1 << 20
)

// Emit streams partial output back to the backend as `chunk` frames.
type Emit func(chunk string)

// Handler executes one allowlisted action. The returned value becomes the
// `result` frame payload.
type Handler func(ctx context.Context, args map[string]any, emit Emit) (any, error)

// Registry maps action name -> handler. It is built once at startup and never
// mutated afterwards.
type Registry struct {
	handlers  map[string]Handler
	timeout   time.Duration
	maxOutput int
}

// Options configures which handlers exist on this agent.
type Options struct {
	// LogPaths bounds which files tail_logs may read.
	LogPaths []string
	// TempPaths bounds which roots clear_temp_files may delete from.
	TempPaths []string
	// DockerSocket is the Docker Engine socket for container actions. The
	// handlers register either way and report the socket as unavailable if it
	// was not mounted, so the failure explains itself.
	DockerSocket string
	// K8sNamespaces are namespaces beyond the agent's own that Kubernetes
	// actions may touch.
	K8sNamespaces []string
	// ReadOnly leaves every mutating handler unregistered, so an approved
	// remediation is refused by this agent rather than executed. Belt and
	// braces for a box an operator never wants touched automatically.
	ReadOnly bool
	// RunTimeout bounds every action (default 90s). MaxOutputBytes bounds the
	// streamed output of every action (default 1 MiB); excess is dropped and
	// a single truncation notice is emitted.
	RunTimeout     time.Duration
	MaxOutputBytes int
}

// NewRegistry builds a read-only allowlist. logPaths bounds which files
// tail_logs may read; nothing outside those patterns is reachable.
func NewRegistry(logPaths []string) *Registry {
	return New(Options{LogPaths: logPaths, ReadOnly: true})
}

// New builds the allowlist described by opts.
func New(opts Options) *Registry {
	handlers := map[string]Handler{
		"get_processes": getProcesses,
		"tail_logs":     tailLogsHandler(opts.LogPaths),
	}

	// Kubernetes handlers only exist in-cluster; off-cluster the actions stay
	// unknown, which is a clearer failure than a connection error.
	k8s := newK8sClient(opts.K8sNamespaces)
	if k8s != nil {
		handlers["k8s_get_pods"] = k8s.getPods
	}

	if !opts.ReadOnly {
		socket := opts.DockerSocket
		if socket == "" {
			socket = "/var/run/docker.sock"
		}
		handlers["restart_container"] = restartContainerHandler(socket)
		handlers["scale_service"] = scaleServiceHandler(socket)
		handlers["restart_nginx"] = restartNginxHandler("restart_nginx")
		handlers["clear_temp_files"] = clearTempFilesHandler(opts.TempPaths)
		handlers["kill_process"] = killProcess
		if k8s != nil {
			handlers["k8s_rollout_restart"] = k8s.rolloutRestart
			handlers["k8s_scale_deployment"] = k8s.scaleDeployment
		}
	}

	r := &Registry{handlers: handlers, timeout: opts.RunTimeout, maxOutput: opts.MaxOutputBytes}
	if r.timeout <= 0 {
		r.timeout = defaultRunTimeout
	}
	if r.maxOutput <= 0 {
		r.maxOutput = defaultMaxOutput
	}
	return r
}

// Names lists the allowlisted actions, for logging and the /healthz payload.
func (r *Registry) Names() []string {
	names := make([]string, 0, len(r.handlers))
	for name := range r.handlers {
		names = append(names, name)
	}
	return names
}

// Run dispatches an action. An unknown name — including any mutating action
// this build does not implement — is an error, never a shell fallback.
func (r *Registry) Run(ctx context.Context, action string, args map[string]any, emit Emit) (any, error) {
	h, ok := r.handlers[action]
	if !ok {
		return nil, fmt.Errorf("action %q is not in this agent's allowlist", action)
	}
	if args == nil {
		args = map[string]any{}
	}
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()

	sent, truncated := 0, false
	capped := func(chunk string) {
		if emit == nil || truncated {
			return
		}
		if sent+len(chunk) > r.maxOutput {
			truncated = true
			emit(chunk[:r.maxOutput-sent] + "\n[output truncated]\n")
			return
		}
		sent += len(chunk)
		emit(chunk)
	}
	return h(ctx, args, capped)
}

// argString reads a string arg with a fallback.
func argString(args map[string]any, key, fallback string) string {
	if v, ok := args[key].(string); ok && v != "" {
		return v
	}
	return fallback
}

// argInt reads a numeric arg (JSON numbers decode as float64), clamped to
// [1, max].
func argInt(args map[string]any, key string, fallback, max int) int {
	n := fallback
	switch v := args[key].(type) {
	case float64:
		n = int(v)
	case int:
		n = v
	}
	if n < 1 {
		n = 1
	}
	if n > max {
		n = max
	}
	return n
}
