package channel

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/aiops/remote-agent/internal/actions"
)

// fakeBackend stands in for backend/src/agents/gateway.ts: it accepts the
// agent's WebSocket, sends commands, and collects the reply frames.
type fakeBackend struct {
	srv      *httptest.Server
	conns    chan *websocket.Conn
	gotToken chan string
}

func newFakeBackend(t *testing.T) *fakeBackend {
	t.Helper()
	b := &fakeBackend{conns: make(chan *websocket.Conn, 1), gotToken: make(chan string, 4)}
	up := websocket.Upgrader{}
	mux := http.NewServeMux()
	mux.HandleFunc("/agents/connect", func(w http.ResponseWriter, r *http.Request) {
		token := r.URL.Query().Get("token")
		select {
		case b.gotToken <- token:
		default:
		}
		if token == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		b.conns <- conn
	})
	b.srv = httptest.NewServer(mux)
	t.Cleanup(b.srv.Close)
	return b
}

func (b *fakeBackend) wsURL(token string) string {
	return "ws" + strings.TrimPrefix(b.srv.URL, "http") + "/agents/connect?token=" + token
}

func startClient(t *testing.T, b *fakeBackend, token func(context.Context, bool) (string, error)) {
	t.Helper()
	c := &Client{
		URLFor:   b.wsURL,
		Token:    token,
		Registry: actions.NewRegistry(nil),
		Log:      slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() { _ = c.Run(ctx) }()
}

func TestCommandRoundTrip(t *testing.T) {
	b := newFakeBackend(t)
	startClient(t, b, func(context.Context, bool) (string, error) { return "jwt-1", nil })

	var conn *websocket.Conn
	select {
	case conn = <-b.conns:
	case <-time.After(5 * time.Second):
		t.Fatal("agent never connected")
	}
	if got := <-b.gotToken; got != "jwt-1" {
		t.Fatalf("connected with token %q", got)
	}

	if err := conn.WriteJSON(map[string]any{
		"type": "command", "id": "cmd-1", "action": "get_processes",
		"args": map[string]any{"limit": 3},
	}); err != nil {
		t.Fatal(err)
	}

	sawChunk := false
	deadline := time.Now().Add(10 * time.Second)
	for {
		_ = conn.SetReadDeadline(deadline)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		var f map[string]any
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		switch f["type"] {
		case "ping":
			continue
		case "chunk":
			if f["id"] != "cmd-1" {
				t.Fatalf("chunk for wrong id: %v", f["id"])
			}
			sawChunk = true
		case "result":
			if f["ok"] != true {
				t.Fatalf("result not ok: %v", f)
			}
			data := f["data"].(map[string]any)
			if len(data["processes"].([]any)) != 3 {
				t.Fatalf("expected 3 processes, got %v", data["processes"])
			}
			if !sawChunk {
				t.Error("no chunk frame before the result")
			}
			return
		default:
			t.Fatalf("unexpected frame: %v", f)
		}
	}
}

func TestDisallowedActionReturnsErrorFrame(t *testing.T) {
	b := newFakeBackend(t)
	startClient(t, b, func(context.Context, bool) (string, error) { return "jwt-1", nil })

	conn := <-b.conns
	if err := conn.WriteJSON(map[string]any{
		"type": "command", "id": "cmd-2", "action": "shell",
		"args": map[string]any{"cmd": "rm -rf /"},
	}); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		var f map[string]any
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		if f["type"] == "ping" {
			continue
		}
		if f["type"] != "error" || f["id"] != "cmd-2" {
			t.Fatalf("expected an error frame for a non-allowlisted action, got %v", f)
		}
		if msg, _ := f["message"].(string); !strings.Contains(msg, "allowlist") {
			t.Errorf("error message should name the allowlist: %q", msg)
		}
		return
	}
}

func TestReconnectsAfterDrop(t *testing.T) {
	b := newFakeBackend(t)
	startClient(t, b, func(context.Context, bool) (string, error) { return "jwt-1", nil })

	first := <-b.conns
	first.Close()
	select {
	case <-b.conns: // reconnected
	case <-time.After(10 * time.Second):
		t.Fatal("agent did not reconnect after the socket dropped")
	}
}
