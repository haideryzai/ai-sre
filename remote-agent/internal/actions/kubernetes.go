package actions

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Kubernetes support (docs/ARCHITECTURE.md §9, phase 5). The agent runs in-cluster and uses
// its own ServiceAccount — there is no kubeconfig to distribute and no cluster
// credential held anywhere else. What the agent can do is therefore bounded by
// RBAC on that ServiceAccount as well as by this allowlist, which is the point:
// an operator can grant read-only access and the mutating actions simply start
// failing with 403 instead of needing a different build.
const (
	saTokenPath     = "/var/run/secrets/kubernetes.io/serviceaccount/token"
	saCAPath        = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
	saNamespacePath = "/var/run/secrets/kubernetes.io/serviceaccount/namespace"
)

type k8sClient struct {
	http      *http.Client
	host      string
	token     string
	namespace string
	// Namespaces the agent may touch. Empty means "its own namespace only".
	allowed []string
}

// newK8sClient returns nil when the agent is not running inside a cluster.
func newK8sClient(allowedNamespaces []string) *k8sClient {
	host := os.Getenv("KUBERNETES_SERVICE_HOST")
	port := os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" {
		return nil
	}
	if port == "" {
		port = "443"
	}
	token, err := os.ReadFile(saTokenPath)
	if err != nil {
		return nil
	}
	ns, err := os.ReadFile(saNamespacePath)
	if err != nil {
		return nil
	}
	pool := x509.NewCertPool()
	if ca, err := os.ReadFile(saCAPath); err == nil {
		pool.AppendCertsFromPEM(ca)
	}
	return &k8sClient{
		host:      fmt.Sprintf("https://%s:%s", host, port),
		token:     strings.TrimSpace(string(token)),
		namespace: strings.TrimSpace(string(ns)),
		allowed:   allowedNamespaces,
		http: &http.Client{
			Timeout:   30 * time.Second,
			Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}},
		},
	}
}

// resolveNamespace defaults to the agent's own namespace and refuses any other
// unless the operator listed it.
func (k *k8sClient) resolveNamespace(requested string) (string, error) {
	if requested == "" || requested == k.namespace {
		return k.namespace, nil
	}
	for _, ns := range k.allowed {
		if ns == requested {
			return requested, nil
		}
	}
	return "", fmt.Errorf("namespace %q is not in this agent's allowlist (own namespace: %s)", requested, k.namespace)
}

func (k *k8sClient) do(ctx context.Context, method, path, contentType string, body []byte) ([]byte, error) {
	var payload io.Reader
	if body != nil {
		payload = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, k.host+path, payload)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+k.token)
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := k.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		// The API server's own message says exactly which RBAC rule is missing;
		// passing it through saves an operator a round of guessing.
		return nil, fmt.Errorf("kubernetes %s %s: %s: %s", method, path, resp.Status, strings.TrimSpace(string(raw)))
	}
	return raw, nil
}

// validateK8sName applies the DNS-1123 character set, which is also what keeps
// a name from escaping into a different API path.
func validateK8sName(name string) error {
	if name == "" || len(name) > 253 {
		return fmt.Errorf("invalid kubernetes name %q", name)
	}
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '.':
		default:
			return fmt.Errorf("name %q contains an unsupported character %q", name, r)
		}
	}
	return nil
}

// k8sGetPods lists pods with the fields that matter for triage: phase, restart
// count, node and the reason a container is not ready.
//
//	namespace string (optional)
//	selector  string (optional label selector)
func (k *k8sClient) getPods(ctx context.Context, args map[string]any, emit Emit) (any, error) {
	ns, err := k.resolveNamespace(argString(args, "namespace", ""))
	if err != nil {
		return nil, err
	}
	query := url.Values{}
	if selector := argString(args, "selector", ""); selector != "" {
		query.Set("labelSelector", selector)
	}
	path := fmt.Sprintf("/api/v1/namespaces/%s/pods", url.PathEscape(ns))
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	raw, err := k.do(ctx, http.MethodGet, path, "", nil)
	if err != nil {
		return nil, err
	}

	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
			Spec struct {
				NodeName string `json:"nodeName"`
			} `json:"spec"`
			Status struct {
				Phase             string `json:"phase"`
				ContainerStatuses []struct {
					Name         string `json:"name"`
					Ready        bool   `json:"ready"`
					RestartCount int    `json:"restartCount"`
					State        map[string]struct {
						Reason string `json:"reason"`
					} `json:"state"`
				} `json:"containerStatuses"`
			} `json:"status"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}

	pods := make([]map[string]any, 0, len(list.Items))
	unhealthy := 0
	for _, item := range list.Items {
		restarts, ready, reason := 0, true, ""
		for _, cs := range item.Status.ContainerStatuses {
			restarts += cs.RestartCount
			if !cs.Ready {
				ready = false
			}
			for state, detail := range cs.State {
				if state != "running" && detail.Reason != "" {
					reason = detail.Reason
				}
			}
		}
		if !ready || item.Status.Phase != "Running" {
			unhealthy++
		}
		pods = append(pods, map[string]any{
			"name":     item.Metadata.Name,
			"phase":    item.Status.Phase,
			"ready":    ready,
			"restarts": restarts,
			"node":     item.Spec.NodeName,
			"reason":   reason,
		})
	}
	if emit != nil {
		emit(fmt.Sprintf("%d pods in %s, %d not healthy\n", len(pods), ns, unhealthy))
	}
	return map[string]any{"namespace": ns, "total": len(pods), "unhealthy": unhealthy, "pods": pods}, nil
}

// rolloutRestart triggers a rolling restart of a deployment, the same way
// `kubectl rollout restart` does: by stamping the pod template annotation that
// makes the Deployment controller roll new pods.
//
//	deployment string (required)
//	namespace  string (optional)
func (k *k8sClient) rolloutRestart(ctx context.Context, args map[string]any, emit Emit) (any, error) {
	name := argString(args, "deployment", "")
	if err := validateK8sName(name); err != nil {
		return nil, fmt.Errorf("k8s_rollout_restart requires a valid 'deployment': %w", err)
	}
	ns, err := k.resolveNamespace(argString(args, "namespace", ""))
	if err != nil {
		return nil, err
	}
	stamp := time.Now().UTC().Format(time.RFC3339)
	patch := fmt.Sprintf(
		`{"spec":{"template":{"metadata":{"annotations":{"aiops.restartedAt":%q}}}}}`, stamp)
	if emit != nil {
		emit(fmt.Sprintf("rolling restart of deployment %s/%s\n", ns, name))
	}
	path := fmt.Sprintf("/apis/apps/v1/namespaces/%s/deployments/%s", url.PathEscape(ns), url.PathEscape(name))
	if _, err := k.do(ctx, http.MethodPatch, path, "application/strategic-merge-patch+json", []byte(patch)); err != nil {
		return nil, err
	}
	return map[string]any{"namespace": ns, "deployment": name, "restarted_at": stamp}, nil
}

// scaleDeployment sets a deployment's replica count through the scale
// subresource.
//
//	deployment string (required)
//	replicas   int    (required, 0..100)
//	namespace  string (optional)
func (k *k8sClient) scaleDeployment(ctx context.Context, args map[string]any, emit Emit) (any, error) {
	name := argString(args, "deployment", "")
	if err := validateK8sName(name); err != nil {
		return nil, fmt.Errorf("k8s_scale_deployment requires a valid 'deployment': %w", err)
	}
	if _, ok := args["replicas"]; !ok {
		return nil, fmt.Errorf("k8s_scale_deployment requires a 'replicas' arg")
	}
	replicas := argInt(args, "replicas", 1, 100)
	ns, err := k.resolveNamespace(argString(args, "namespace", ""))
	if err != nil {
		return nil, err
	}

	path := fmt.Sprintf("/apis/apps/v1/namespaces/%s/deployments/%s/scale", url.PathEscape(ns), url.PathEscape(name))
	before, err := k.do(ctx, http.MethodGet, path, "", nil)
	if err != nil {
		return nil, err
	}
	var current struct {
		Spec struct {
			Replicas int `json:"replicas"`
		} `json:"spec"`
	}
	_ = json.Unmarshal(before, &current)

	if emit != nil {
		emit(fmt.Sprintf("scaling %s/%s: %d -> %d replicas\n", ns, name, current.Spec.Replicas, replicas))
	}
	patch := fmt.Sprintf(`{"spec":{"replicas":%d}}`, replicas)
	if _, err := k.do(ctx, http.MethodPatch, path, "application/merge-patch+json", []byte(patch)); err != nil {
		return nil, err
	}
	return map[string]any{
		"namespace":       ns,
		"deployment":      name,
		"replicas_before": current.Spec.Replicas,
		"replicas_after":  replicas,
	}, nil
}
