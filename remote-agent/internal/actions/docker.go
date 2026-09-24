package actions

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Docker Engine API version negotiated with. 1.41 ships with Docker 20.10, so
// it is the oldest engine a current install is likely to be running.
const dockerAPIVersion = "v1.41"

// dockerClient talks to the local Docker daemon over its unix socket. The
// daemon is not reachable unless the operator mounted the socket into the
// agent, which is the intended opt-in for container remediation.
type dockerClient struct {
	http   *http.Client
	socket string
}

func newDockerClient(socket string) *dockerClient {
	return &dockerClient{
		socket: socket,
		http: &http.Client{
			Timeout: 60 * time.Second,
			Transport: &http.Transport{
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return (&net.Dialer{}).DialContext(ctx, "unix", socket)
				},
			},
		},
	}
}

func (d *dockerClient) available() bool {
	info, err := os.Stat(d.socket)
	return err == nil && info.Mode()&os.ModeSocket != 0
}

func (d *dockerClient) do(ctx context.Context, method, path string, body any) ([]byte, error) {
	if !d.available() {
		return nil, fmt.Errorf("docker socket %s is not available to this agent; mount it to enable container actions", d.socket)
	}
	var payload io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://docker/"+dockerAPIVersion+path, payload)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := d.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("docker %s %s: %s: %s", method, path, resp.Status, strings.TrimSpace(string(raw)))
	}
	return raw, nil
}

// restartContainerHandler restarts one container by name or id.
//
//	container string (required)
//	timeout   int    (seconds the daemon waits for a graceful stop, default 10)
func restartContainerHandler(socket string) Handler {
	d := newDockerClient(socket)
	return func(ctx context.Context, args map[string]any, emit Emit) (any, error) {
		name := argString(args, "container", "")
		if name == "" {
			return nil, fmt.Errorf("restart_container requires a 'container' arg")
		}
		if err := validateDockerName(name); err != nil {
			return nil, err
		}
		timeout := argInt(args, "timeout", 10, 300)

		// Read the pre-restart state so the result says what actually changed
		// rather than just "ok".
		before, _ := d.inspect(ctx, name)
		if emit != nil {
			emit(fmt.Sprintf("restarting container %s (was %s)\n", name, before))
		}
		path := fmt.Sprintf("/containers/%s/restart?t=%d", url.PathEscape(name), timeout)
		if _, err := d.do(ctx, http.MethodPost, path, nil); err != nil {
			return nil, err
		}
		after, err := d.inspect(ctx, name)
		if err != nil {
			// The restart itself succeeded; not being able to read back the
			// state is worth reporting but is not a failure of the action.
			after = "unknown"
		}
		return map[string]any{"container": name, "state_before": before, "state_after": after}, nil
	}
}

func (d *dockerClient) inspect(ctx context.Context, name string) (string, error) {
	raw, err := d.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/json", nil)
	if err != nil {
		return "", err
	}
	var out struct {
		State struct {
			Status string `json:"Status"`
		} `json:"State"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	return out.State.Status, nil
}

// scaleServiceHandler changes the replica count of a Swarm service. Plain
// `docker run` containers have no replica count to change, so this action is
// only meaningful on a Swarm; on Kubernetes use k8s_scale_deployment.
//
//	service  string (required)
//	replicas int    (required, 0..100)
func scaleServiceHandler(socket string) Handler {
	d := newDockerClient(socket)
	return func(ctx context.Context, args map[string]any, emit Emit) (any, error) {
		name := argString(args, "service", "")
		if name == "" {
			return nil, fmt.Errorf("scale_service requires a 'service' arg")
		}
		if err := validateDockerName(name); err != nil {
			return nil, err
		}
		replicas, ok := args["replicas"]
		if !ok {
			return nil, fmt.Errorf("scale_service requires a 'replicas' arg")
		}
		count := argInt(map[string]any{"replicas": replicas}, "replicas", 1, 100)

		raw, err := d.do(ctx, http.MethodGet, "/services/"+url.PathEscape(name), nil)
		if err != nil {
			return nil, fmt.Errorf("%w (scale_service needs a Swarm service)", err)
		}
		var svc struct {
			ID      string `json:"ID"`
			Version struct {
				Index int64 `json:"Index"`
			} `json:"Version"`
			Spec map[string]any `json:"Spec"`
		}
		if err := json.Unmarshal(raw, &svc); err != nil {
			return nil, err
		}

		mode, _ := svc.Spec["Mode"].(map[string]any)
		replicated, _ := mode["Replicated"].(map[string]any)
		if replicated == nil {
			return nil, fmt.Errorf("service %q is not replicated (global services cannot be scaled)", name)
		}
		previous := replicated["Replicas"]
		replicated["Replicas"] = count

		if emit != nil {
			emit(fmt.Sprintf("scaling %s: %v -> %d replicas\n", name, previous, count))
		}
		path := fmt.Sprintf("/services/%s/update?version=%d", url.PathEscape(svc.ID), svc.Version.Index)
		if _, err := d.do(ctx, http.MethodPost, path, svc.Spec); err != nil {
			return nil, err
		}
		return map[string]any{"service": name, "replicas_before": previous, "replicas_after": count}, nil
	}
}

// validateDockerName keeps a name from being used to reach a different Engine
// API endpoint. Docker's own character set is the allowlist.
func validateDockerName(name string) error {
	if len(name) > 255 {
		return fmt.Errorf("name %q is too long", name)
	}
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '_', r == '-', r == '.':
		default:
			return fmt.Errorf("name %q contains an unsupported character %q", name, r)
		}
	}
	return nil
}
