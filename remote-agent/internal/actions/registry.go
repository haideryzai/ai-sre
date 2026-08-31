// Package actions implements the agent's fixed action allowlist (README §5.3).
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
)

// Emit streams partial output back to the backend as `chunk` frames.
type Emit func(chunk string)

// Handler executes one allowlisted action. The returned value becomes the
// `result` frame payload.
type Handler func(ctx context.Context, args map[string]any, emit Emit) (any, error)

// Registry maps action name -> handler. It is built once at startup and never
// mutated afterwards.
type Registry struct {
	handlers map[string]Handler
}

// NewRegistry builds the allowlist. logPaths bounds which files tail_logs may
// read; nothing outside those patterns is reachable.
func NewRegistry(logPaths []string) *Registry {
	return &Registry{handlers: map[string]Handler{
		"get_processes": getProcesses,
		"tail_logs":     tailLogsHandler(logPaths),
	}}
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
	return h(ctx, args, emit)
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
