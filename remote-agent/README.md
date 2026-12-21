# Remote Agent (`aiops-agent`)

A single static Go binary installed on each monitored server (docs/ARCHITECTURE.md §5). It:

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

Read-only actions, always available:

| action | args | notes |
| --- | --- | --- |
| `get_processes` | `limit` (≤200), `sort` (`cpu`\|`mem`) | two `/proc` samples 300ms apart for CPU% |
| `tail_logs` | `path`, `lines` (≤5000), `grep` | `path` must match `--log-paths`; `grep` filters before the line limit |
| `k8s_get_pods` | namespace | only registered when running in-cluster |

Mutating actions are registered **unless the agent is read-only** (`AIOPS_READ_ONLY=true`):
`restart_container`, `scale_service`, `restart_nginx`, `clear_temp_files` (only
under `AIOPS_TEMP_PATHS`), `kill_process`, and in-cluster `k8s_rollout_restart` /
`k8s_scale_deployment`. The agent never decides to run them: the backend sends
one only after a stored proposal, a passing policy check and a recorded approval
(docs/ARCHITECTURE.md §7.4). Every action has a 90 s timeout and its output is
capped at 1 MiB. Container actions need the Docker socket, which the compose file
leaves unmounted because mounting it is root-equivalent on the host.

## Build & run

The self-hosted stack already runs one of these for the backend's own host
(root `docker-compose.yml`); the instructions below are for watching an
*additional* server, or for running the agent from source.

```bash
go build -o aiops-agent ./cmd/aiops-agent

# an agent on some other server: consume the one-time token printed by POST /servers
./aiops-agent --enroll-token=enroll_xxx --backend-url=http://aiops-host:4000

# an agent on the backend's own host: it claims the local server row itself
./aiops-agent --internal-secret="$INTERNAL_API_SECRET" --backend-url=http://localhost:4000

# later runs read the stored credentials; neither flag is needed
./aiops-agent --backend-url=http://localhost:4000
```

Registration retries with backoff instead of exiting, because on a fresh
self-hosted install the agent starts before anyone has signed up — the backend
answers `409` until the first user creates the organization.

Flags (each has an `AIOPS_`-prefixed env equivalent):

| flag | env | default |
| --- | --- | --- |
| `--backend-url` | `AIOPS_BACKEND_URL` | `http://localhost:4000` |
| `--loki-url` | `AIOPS_LOKI_URL` | `http://localhost:3100` (empty disables shipping) |
| `--enroll-token` | `AIOPS_ENROLL_TOKEN` | — (remote servers, first run only) |
| `--internal-secret` | `AIOPS_INTERNAL_SECRET` | — (agent on the backend's own host) |
| `--server-name` | `AIOPS_SERVER_NAME` | the machine's hostname |
| `--state` | `AIOPS_STATE_PATH` | `/etc/aiops-agent/agent.json` as root, else `~/.config/aiops-agent/agent.json` |
| `--metrics-addr` | `AIOPS_METRICS_ADDR` | `:9101` |
| `--log-paths` | `AIOPS_LOG_PATHS` | `/var/log/syslog,/var/log/nginx/*.log` |

`--log-paths` does double duty: it is both what gets shipped to Loki and the
allowlist `tail_logs` may read.

## Credentials

Two ways to get them. `POST /internal/agents/bootstrap` (internal secret, local
host only, never exposed through the frontend proxy) creates or re-uses the
local server row and rotates its credentials — that is how the compose agent
self-registers. `POST /agents/enroll` exchanges an operator-issued one-time
token, for agents on other machines.

Either way the result is `client_id` + `client_secret`,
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
