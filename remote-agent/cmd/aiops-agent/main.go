// Command aiops-agent is the Remote Agent daemon (docs/ARCHITECTURE.md §5): it enrolls once,
// exposes node metrics for Prometheus, ships logs to Loki, and holds an
// outbound WebSocket to the backend that carries structured, allowlisted
// commands only.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/aiops/remote-agent/internal/actions"
	"github.com/aiops/remote-agent/internal/channel"
	"github.com/aiops/remote-agent/internal/config"
	"github.com/aiops/remote-agent/internal/enroll"
	"github.com/aiops/remote-agent/internal/logship"
	"github.com/aiops/remote-agent/internal/metrics"
)

func main() {
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := run(log); err != nil {
		log.Error("agent exited", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := config.Load(os.Args[1:])
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	state, err := config.LoadState(cfg.StatePath)
	if err != nil {
		return err
	}
	enroller := enroll.New(cfg.BackendURL)

	if state == nil {
		state, err = acquireCredentials(ctx, cfg, enroller, log)
		if err != nil {
			return err
		}
		if err := config.SaveState(cfg.StatePath, state); err != nil {
			return fmt.Errorf("could not persist credentials: %w", err)
		}
		log.Info("registered", "server_id", state.ServerID, "state", cfg.StatePath)
	} else {
		log.Info("using stored credentials", "server_id", state.ServerID, "state", cfg.StatePath)
	}

	tokens := &tokenManager{enroller: enroller, state: state, log: log}

	var wg sync.WaitGroup

	// Prometheus scrape endpoint.
	collector := metrics.NewCollector(state.ServerID, cfg.Hostname)
	srv := &http.Server{
		Addr:              cfg.MetricsAddr,
		Handler:           collector.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		log.Info("metrics endpoint listening", "addr", cfg.MetricsAddr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("metrics endpoint failed", "err", err)
		}
	}()

	// Log shipping to Loki.
	wg.Add(1)
	go func() {
		defer wg.Done()
		logship.New(cfg.LokiURL, state.ServerID, cfg.Hostname, cfg.LogPaths, log).Run(ctx)
	}()

	// Command channel.
	client := &channel.Client{
		URLFor: cfg.WebSocketURL,
		Token:  tokens.Get,
		Registry: actions.New(actions.Options{
			LogPaths:      cfg.LogPaths,
			TempPaths:     cfg.TempPaths,
			DockerSocket:  cfg.DockerSocket,
			K8sNamespaces: cfg.K8sNamespaces,
			ReadOnly:      cfg.ReadOnly,
		}),
		Log: log,
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		if err := client.Run(ctx); err != nil {
			log.Error("command channel stopped", "err", err)
		}
	}()

	<-ctx.Done()
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
	wg.Wait()
	return nil
}

// acquireCredentials obtains durable credentials on first run and keeps trying
// until it succeeds or the process is stopped. Two paths:
//
//   - --enroll-token: an agent on some other server, enrolled by an operator
//     who pasted the one-time token printed by POST /servers.
//   - --internal-secret: the self-hosted agent that ships in docker-compose.yml
//     and runs on the backend's own host. It claims the local server row itself.
//
// Retrying matters for the self-hosted case: the whole stack starts at once, so
// the agent is usually up before anyone has registered and created the org.
func acquireCredentials(
	ctx context.Context,
	cfg *config.Config,
	enroller *enroll.Client,
	log *slog.Logger,
) (*config.State, error) {
	if cfg.EnrollToken == "" && cfg.InternalSecret == "" {
		return nil, fmt.Errorf("no credentials at %s: pass --enroll-token (remote server) "+
			"or --internal-secret (agent on the backend's own host)", cfg.StatePath)
	}

	backoff := 2 * time.Second
	for {
		var state *config.State
		var err error
		if cfg.EnrollToken != "" {
			state, _, err = enroller.Enroll(ctx, cfg.EnrollToken)
		} else {
			state, err = enroller.Bootstrap(ctx, cfg.InternalSecret, cfg.ServerName, cfg.Hostname)
		}
		if err == nil {
			return state, nil
		}

		switch {
		case errors.Is(err, enroll.ErrNotReady):
			log.Info("waiting for the first user to register in the app", "retry_in", backoff)
		case errors.Is(err, enroll.ErrRevoked) && cfg.EnrollToken != "":
			// A spent or revoked token never becomes valid again.
			return nil, fmt.Errorf("enrollment token rejected: %w", err)
		default:
			log.Warn("registration failed", "err", err, "retry_in", backoff)
		}

		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

// tokenRefreshAfter is well inside the backend's default 24h agent JWT TTL.
const tokenRefreshAfter = 12 * time.Hour

// tokenManager caches the scoped agent JWT and re-mints it from durable client
// credentials when it ages out or the backend rejects it.
type tokenManager struct {
	enroller *enroll.Client
	state    *config.State
	log      *slog.Logger

	mu        sync.Mutex
	token     string
	fetchedAt time.Time
}

func (t *tokenManager) Get(ctx context.Context, force bool) (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !force && t.token != "" && time.Since(t.fetchedAt) < tokenRefreshAfter {
		return t.token, nil
	}
	token, err := t.enroller.Token(ctx, t.state)
	if err != nil {
		if errors.Is(err, enroll.ErrRevoked) {
			// Credentials were revoked from the backend; the operator must
			// re-enroll. Keep retrying so the agent recovers if they do.
			t.log.Error("credentials rejected by backend; re-enrollment required", "err", err)
		}
		return "", err
	}
	t.token, t.fetchedAt = token, time.Now()
	return token, nil
}
