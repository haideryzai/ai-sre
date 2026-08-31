# Remote Agent (`aiops-agent`)

A single static Go binary installed on each monitored server (README §5). It:

- exposes node metrics for Prometheus to scrape (`/metrics`, default `:9101`)
- ships configured log files to Loki
- holds an **outbound** WebSocket to the backend command channel — no inbound
  port is ever opened on the monitored server
- executes **only** the actions in its compiled-in allowlist

## Safety boundary

`internal/actions/registry.go` is the whole story: the protocol carries a
structured action name plus typed args, and an action that is not in the
registry is refused before any code runs. There is no shell handler and no way
to register one at runtime, so `{"action":"shell","cmd":"rm -rf /"}` is not
representable.

This build ships the Phase-1 read-only actions:

| action | args | notes |
| --- | --- | --- |
| `get_processes` | `limit` (≤200), `sort` (`cpu`\|`mem`) | two `/proc` samples 300ms apart for CPU% |
| `tail_logs` | `path`, `lines` (≤5000), `grep` | `path` must match `--log-paths`; `grep` filters before the line limit |

Mutating actions (`restart_nginx`, `kill_process`, …) are Phase 3. They will
land here only behind the backend's proposal → policy → human-approval path
(root README §7.4).

## Build & run

```bash
go build -o aiops-agent ./cmd/aiops-agent

# first run: consume the one-time enrollment token printed by POST /servers
./aiops-agent --enroll-token=enroll_xxx --backend-url=http://localhost:4000

# later runs read the stored credentials; no token needed
./aiops-agent --backend-url=http://localhost:4000
```

Flags (each has an `AIOPS_`-prefixed env equivalent):

| flag | env | default |
| --- | --- | --- |
| `--backend-url` | `AIOPS_BACKEND_URL` | `http://localhost:4000` |
| `--loki-url` | `AIOPS_LOKI_URL` | `http://localhost:3100` (empty disables shipping) |
| `--enroll-token` | `AIOPS_ENROLL_TOKEN` | — (first run only) |
| `--state` | `AIOPS_STATE_PATH` | `/etc/aiops-agent/agent.json` as root, else `~/.config/aiops-agent/agent.json` |
| `--metrics-addr` | `AIOPS_METRICS_ADDR` | `:9101` |
| `--log-paths` | `AIOPS_LOG_PATHS` | `/var/log/syslog,/var/log/nginx/*.log` |

`--log-paths` does double duty: it is both what gets shipped to Loki and the
allowlist `tail_logs` may read.

## Credentials

Enrollment exchanges the one-time token for `client_id` + `client_secret`,
written to the state file with mode `0600`. Those durable credentials mint a
short-lived scoped JWT (`POST /agents/token`), refreshed every 12h and
immediately on a `401` from the command channel. Revoking the credentials in the
backend kills the server's access on the next refresh.

## Metrics

Names follow node_exporter conventions (`node_cpu_seconds_total`,
`node_memory_*_bytes`, `node_filesystem_*_bytes`, `node_network_*_bytes_total`,
`node_load1/5/15`) so existing PromQL and Grafana panels work. **Every series
carries `server_id`** — the Agent Engine scopes investigation queries with
`server_id="<id>"`, so an unlabelled series would be invisible to it.

Point Prometheus at the agent (`infra/prometheus/prometheus.yml`); in dev the
container reaches a host-run agent at `host.docker.internal:9101`.

## Tests

```bash
go test ./...
```

`internal/channel/client_test.go` runs the agent against a fake backend that
speaks the real gateway protocol: command round-trip with streamed chunks,
rejection of non-allowlisted actions, and reconnect after a dropped socket.
