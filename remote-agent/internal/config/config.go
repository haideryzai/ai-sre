// Package config loads agent configuration from flags and environment, and
// persists durable enrollment credentials to a state file.
package config

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Config is the resolved runtime configuration of the agent.
type Config struct {
	BackendURL     string   // e.g. http://localhost:4000
	LokiURL        string   // e.g. http://localhost:3100 ("" disables log shipping)
	EnrollToken    string   // one-time token, for agents on servers other than the backend's
	InternalSecret string   // backend INTERNAL_API_SECRET, for the self-hosted local agent
	ServerName     string   // display name of this server in the app
	StatePath      string   // where durable credentials live
	MetricsAddr    string   // listen address for the Prometheus scrape endpoint
	LogPaths       []string // files/globs the agent may read and ship
	TempPaths      []string // roots clear_temp_files may delete from
	DockerSocket   string   // Docker Engine socket for container actions
	K8sNamespaces  []string // namespaces beyond its own the agent may act on
	ReadOnly       bool     // refuse every mutating action on this host
	Hostname       string
}

// State is the durable, on-disk credential set written after enrollment.
type State struct {
	ServerID     string `json:"server_id"`
	OrgID        string `json:"org_id"`
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
}

const defaultLogPaths = "/var/log/syslog,/var/log/nginx/*.log"

// Mirrors actions.defaultTempPaths; kept here so the value is visible in
// --help rather than buried in the handler.
const defaultTempPaths = "/tmp,/var/tmp,/var/cache/aiops"

// Load resolves configuration; flags win over environment.
func Load(args []string) (*Config, error) {
	fs := flag.NewFlagSet("aiops-agent", flag.ContinueOnError)
	c := &Config{}
	fs.StringVar(&c.BackendURL, "backend-url", env("AIOPS_BACKEND_URL", "http://localhost:4000"), "backend base URL")
	fs.StringVar(&c.LokiURL, "loki-url", env("AIOPS_LOKI_URL", "http://localhost:3100"), "Loki base URL (empty disables log shipping)")
	fs.StringVar(&c.EnrollToken, "enroll-token", env("AIOPS_ENROLL_TOKEN", ""), "one-time enrollment token (remote servers, first run only)")
	fs.StringVar(&c.InternalSecret, "internal-secret", env("AIOPS_INTERNAL_SECRET", ""), "backend internal secret; lets an agent on the backend's own host self-register")
	fs.StringVar(&c.ServerName, "server-name", env("AIOPS_SERVER_NAME", ""), "name this server appears under in the app (default: the host's hostname)")
	fs.StringVar(&c.StatePath, "state", env("AIOPS_STATE_PATH", defaultStatePath()), "path to the credential state file")
	fs.StringVar(&c.MetricsAddr, "metrics-addr", env("AIOPS_METRICS_ADDR", ":9101"), "listen address for /metrics")
	logPaths := fs.String("log-paths", env("AIOPS_LOG_PATHS", defaultLogPaths), "comma-separated log files/globs the agent may read")
	tempPaths := fs.String("temp-paths", env("AIOPS_TEMP_PATHS", defaultTempPaths), "comma-separated roots clear_temp_files may delete from")
	k8sNamespaces := fs.String("k8s-namespaces", env("AIOPS_K8S_NAMESPACES", ""), "extra Kubernetes namespaces this agent may act on (its own is always allowed)")
	fs.StringVar(&c.DockerSocket, "docker-socket", env("AIOPS_DOCKER_SOCKET", "/var/run/docker.sock"), "Docker Engine socket used by container actions")
	fs.BoolVar(&c.ReadOnly, "read-only", env("AIOPS_READ_ONLY", "") == "true", "register no mutating actions on this host, even approved ones")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}

	c.BackendURL = strings.TrimRight(c.BackendURL, "/")
	c.LokiURL = strings.TrimRight(c.LokiURL, "/")
	c.LogPaths = splitList(*logPaths)
	c.TempPaths = splitList(*tempPaths)
	c.K8sNamespaces = splitList(*k8sNamespaces)
	c.Hostname = hostname()
	if c.ServerName == "" {
		c.ServerName = c.Hostname
	}
	if c.BackendURL == "" {
		return nil, errors.New("backend-url is required")
	}
	return c, nil
}

// splitList parses a comma-separated flag into trimmed, non-empty entries.
func splitList(raw string) []string {
	var out []string
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}

// WebSocketURL is the command-channel endpoint derived from BackendURL.
func (c *Config) WebSocketURL(token string) string {
	ws := strings.Replace(strings.Replace(c.BackendURL, "https://", "wss://", 1), "http://", "ws://", 1)
	return fmt.Sprintf("%s/agents/connect?token=%s", ws, token)
}

// LoadState reads persisted credentials. A missing file is not an error.
func LoadState(path string) (*State, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var s State
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, fmt.Errorf("state file %s is corrupt: %w", path, err)
	}
	if s.ClientID == "" || s.ClientSecret == "" {
		return nil, nil
	}
	return &s, nil
}

// SaveState writes credentials with owner-only permissions.
func SaveState(path string, s *State) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// hostname resolves the name of the machine being watched. In a container the
// kernel hostname is the container id, which is useless as a server name — the
// compose file mounts the host's /etc/hostname so the agent can report the real
// box it is monitoring.
func hostname() string {
	if raw, err := os.ReadFile("/etc/host-hostname"); err == nil {
		if name := strings.TrimSpace(string(raw)); name != "" {
			return name
		}
	}
	name, _ := os.Hostname()
	return name
}

func defaultStatePath() string {
	if os.Geteuid() == 0 {
		return "/etc/aiops-agent/agent.json"
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "agent-state.json"
	}
	return filepath.Join(home, ".config", "aiops-agent", "agent.json")
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
