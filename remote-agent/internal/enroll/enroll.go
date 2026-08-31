// Package enroll exchanges a one-time enrollment token for durable client
// credentials, and those credentials for short-lived scoped agent JWTs
// (README §5.2).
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

func (c *Client) post(ctx context.Context, path string, body any, out any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BackendURL+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("%w: %s", ErrRevoked, bytes.TrimSpace(payload))
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s -> %d: %s", path, resp.StatusCode, bytes.TrimSpace(payload))
	}
	return json.Unmarshal(payload, out)
}
