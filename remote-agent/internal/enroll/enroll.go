// Package enroll exchanges a one-time enrollment token for durable client
// credentials, and those credentials for short-lived scoped agent JWTs
// (docs/ARCHITECTURE.md §5.2).
package enroll

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/aiops/remote-agent/internal/config"
)

// Client talks to the backend's /agents/* endpoints.
type Client struct {
	BackendURL string
	HTTP       *http.Client
}

func New(backendURL string) *Client {
	return &Client{BackendURL: backendURL, HTTP: &http.Client{Timeout: 15 * time.Second}}
}

type enrollResponse struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	ServerID     string `json:"server_id"`
	OrgID        string `json:"org_id"`
	AgentJWT     string `json:"agent_jwt"`
}

type tokenResponse struct {
	AgentJWT string `json:"agent_jwt"`
	ServerID string `json:"server_id"`
}

// Enroll consumes the one-time token and returns durable credentials plus a
// first JWT. The token is single-use: the backend rejects a replay.
func (c *Client) Enroll(ctx context.Context, enrollmentToken string) (*config.State, string, error) {
	var out enrollResponse
	err := c.post(ctx, "/agents/enroll", map[string]string{"enrollment_token": enrollmentToken}, &out)
	if err != nil {
		return nil, "", err
	}
	return &config.State{
		ServerID:     out.ServerID,
		OrgID:        out.OrgID,
		ClientID:     out.ClientID,
		ClientSecret: out.ClientSecret,
	}, out.AgentJWT, nil
}

// Bootstrap claims the local server row using the backend's internal secret.
// This is the self-hosted path: the agent runs on the same host as the backend
// (docker-compose.yml), so no operator-pasted enrollment token is needed.
// Agents on other servers use Enroll instead.
func (c *Client) Bootstrap(ctx context.Context, internalSecret, name, hostname string) (*config.State, error) {
	var out enrollResponse
	err := c.postWithHeaders(ctx, "/internal/agents/bootstrap",
		map[string]string{"name": name, "hostname": hostname},
		map[string]string{"x-internal-secret": internalSecret}, &out)
	if err != nil {
		return nil, err
	}
	return &config.State{
		ServerID:     out.ServerID,
		OrgID:        out.OrgID,
		ClientID:     out.ClientID,
		ClientSecret: out.ClientSecret,
	}, nil
}

// Token refreshes a scoped agent JWT from durable credentials.
func (c *Client) Token(ctx context.Context, s *config.State) (string, error) {
	var out tokenResponse
	err := c.post(ctx, "/agents/token", map[string]string{
		"client_id":     s.ClientID,
		"client_secret": s.ClientSecret,
	}, &out)
	if err != nil {
		return "", err
	}
	return out.AgentJWT, nil
}

// ErrRevoked signals credentials the backend no longer accepts; the operator
// must re-enroll. Retrying will not help.
var ErrRevoked = errors.New("agent credentials rejected (revoked or unknown)")

// ErrNotReady means the backend is up but has no organization yet — nobody has
// signed up. The agent retries until the first user registers.
var ErrNotReady = errors.New("backend has no organization yet")

func (c *Client) post(ctx context.Context, path string, body any, out any) error {
	return c.postWithHeaders(ctx, path, body, nil, out)
}

func (c *Client) postWithHeaders(ctx context.Context, path string, body any, headers map[string]string, out any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BackendURL+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("%w: %s", ErrRevoked, bytes.TrimSpace(payload))
	}
	if resp.StatusCode == http.StatusConflict {
		return fmt.Errorf("%w: %s", ErrNotReady, bytes.TrimSpace(payload))
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s -> %d: %s", path, resp.StatusCode, bytes.TrimSpace(payload))
	}
	return json.Unmarshal(payload, out)
}
