# AI SRE/DevOps Copilot — Engineering Plan

A production-grade platform where users connect servers and ask operational
questions in natural language ("Why is nginx returning 502?", "Show all
unhealthy containers", "Why did revenue drop yesterday?"). An AI layer
investigates autonomously across metrics, logs, and events, explains root
cause, proposes fixes, and executes **only approved** remediations through a
secure, audited command channel.

The product is not a chatbot wrapped around metrics — it is an investigator. The
differentiator over Datadog / New Relic / Dynatrace is the agentic layer that
correlates evidence and acts, gated by human approval and a whitelisted action
set.

---

## Quick start (self-hosted)

Clone this repo **on the server you want to watch** and start the stack:

```bash
cp .env.example .env      # optional: change ports and secrets
docker compose up -d --build
```

Open `http://<server-host>:5173` and register the first user. That sign-up
creates the organization; the agent bundled in the compose file then registers
itself as the local server and starts reporting — no enrollment token, no
manual setup. Metrics and logs from this host land in the same stack
(Prometheus `:9090`, Loki `:3100`). Grafana is optional and off by default:
`npm run grafana` starts it on `:3001`. It has anonymous read access to every
server's telemetry and bypasses the app's per-tenant query scoping, so use it
only on a single-tenant box.

Everything runs on one box by default. **Watching more servers is the same
product, not a different one:** create the server in the app, then run the agent
image on that machine with the one-time token it prints:

```bash
docker run -d --pid=host -v /var/log:/var/log:ro \
  aiops/remote-agent:dev \
  --backend-url=http://<this-server>:4000 --loki-url=http://<this-server>:3100 \
  --enroll-token=enroll_xxx
```

Useful commands:

| command | what it does |
|---|---|
| `npm run up` | `docker compose up -d --build` |
| `npm run down` | stop the stack |
| `npm run logs` | tail backend + engine + frontend |
| `npm run infra:up` | Postgres/Redis/telemetry only, for running services from source |

The LLM provider defaults to `mock`, which streams a canned investigation and
still queries real Prometheus. Set `LLM_PROVIDER=anthropic` and
`ANTHROPIC_API_KEY` in `.env` for real reasoning.

---

## 0. Terminology (read this first)

The original vision used the word "agent" for two distinct things. This plan
keeps them strictly separate:

| Term | What it is | Language | Where it runs |
|------|-----------|----------|---------------|
| **Backend** | API gateway, auth, RBAC, policy, audit, command dispatch, DB owner | Node / Express / PostgreSQL | Platform infra |
| **Agent Engine** | The AI reasoning service — multi-agent LangGraph workflow | Python | Platform infra |
| **Frontend** | Web UI | React | Browser |
| **Remote Agent** | A small daemon installed on each *monitored* server | Go (recommended) | Customer servers |

The **three core services** are Backend, Agent Engine, Frontend. The **Remote
Agent** is a separately distributed binary, not one of the three, but it's
planned here in full because the security model depends on it.

---

## 1. System Architecture

```text
                         ┌──────────────────────┐
                         │      Frontend         │
                         │   React + Vite        │
                         └───────────┬───────────┘
                                     │ HTTPS (REST + SSE/WebSocket)
                                     ▼
                         ┌──────────────────────┐
                         │      Backend          │
                         │  Node / Express / PG  │
                         │                       │
                         │  • Auth / RBAC        │
                         │  • Action policy      │
                         │  • Command dispatch   │
                         │  • Audit log          │
                         │  • Investigation API  │
                         └───┬───────────────┬───┘
            internal HTTP/SSE│               │ persistent WebSocket
                             ▼               │ (outbound from agents)
                 ┌──────────────────────┐    │
                 │    Agent Engine       │    │
                 │  Python / LangGraph   │    │
                 │                       │    │
                 │  • Planner / Router   │    │
                 │  • Monitoring agent   │    │
                 │  • Log-analysis agent │    │
                 │  • Root-cause agent   │    │
                 │  • Remediation agent  │    │
                 └───┬──────────────┬────┘    │
       read-only     │              │ active  │
       PromQL/LogQL  ▼              │ tools   │
        ┌─────────────────┐        └─────────┤
        │ Prometheus/Loki │                  │
        └────────▲────────┘                  ▼
                 │ scrape/push      ┌──────────────────────┐
                 └──────────────────┤   Remote Agents      │
                                    │  Server A / B / C    │
                                    │  (Go daemon)         │
                                    └──────────────────────┘
```

### The two data paths (this is the core design idea)

1. **Passive telemetry (read-only, continuous).**
   Remote agents expose metrics (node + container) that Prometheus scrapes, and
   ship logs to Loki. The Agent Engine reads telemetry by querying Prometheus
   (PromQL) and Loki (LogQL) directly. No approval needed — it's all read-only.

2. **Active commands (on-demand & remediation).**
   Anything that runs a command on a server — a targeted diagnostic, or a
   remediation like restarting a container — flows
   `Agent Engine → Backend → Remote Agent`. The Backend is the single
   choke point that enforces policy, requires approval for mutating actions,
   and writes the audit log. The Agent Engine never talks to a server directly.

This split keeps the hot read path fast and the write path safe and auditable.

---

## 2. Service 1 — Backend (Node / Express / PostgreSQL)

The backend is the trust boundary. Every server connection, every policy
decision, and every audit record lives here.

### 2.1 Responsibilities

- User / org authentication and session management
- RBAC and per-action authorization
- Server registry and Remote Agent enrollment
- The persistent command channel to Remote Agents (WebSocket)
- Tool-dispatch API the Agent Engine calls for active tools
- Investigation lifecycle (start, stream, persist findings)
- Incident management
- Remediation approval workflow
- Action policy storage and evaluation
- Immutable audit log
- Metrics/logs proxy (scoped PromQL/LogQL on behalf of the frontend)

### 2.2 Suggested module structure

Express is the chosen framework. Keep it modular so it doesn't rot:

```text
backend/
  src/
    config/            env, db pool, redis
    auth/              login, jwt, refresh, password
    rbac/              roles, permissions, policy evaluation
    orgs/              organizations, members, invites
    servers/           registry, enrollment tokens
    agents/            websocket gateway, command dispatch, result streams
    investigations/    start run, SSE relay, persistence
    incidents/         CRUD, linkage to investigations
    events/            deploy/config/scale timeline
    actions/           proposals, approve/reject, execution
    policies/          action policy CRUD + evaluation (incl. pre-approval)
    dbconnections/     customer DB credentials + read-only query execution
    metrics/           Prometheus/Loki proxy
    insights/          cost/capacity read-model over Prometheus
    settings/          deployment facts for the UI (no secrets)
    audit/             append-only audit writer + query
    internal/          service-to-service routes (Agent Engine only)
    middleware/        authn, authz, tenant scoping, rate limit
    db/                migrations, queries (use a query builder, not raw)
```

### 2.3 PostgreSQL schema (key tables)

```sql
organizations      (id, name, created_at)
users              (id, email, password_hash, created_at)
memberships        (id, org_id, user_id, role)             -- role: owner|admin|engineer|viewer
servers            (id, org_id, name, hostname, status, last_seen_at, labels jsonb)
agent_credentials  (id, server_id, client_id, secret_hash, revoked_at)
investigations     (id, org_id, user_id, question, scope jsonb, status, summary, created_at)
investigation_steps(id, investigation_id, type, content jsonb, created_at)  -- streamed reasoning trace
tool_calls         (id, investigation_id, tool, args jsonb, result jsonb, ms, created_at)
incidents          (id, org_id, title, severity, status, root_cause, investigation_id, created_at)
remediation_proposals
                   (id, org_id, investigation_id, action, target jsonb,
                    confidence, rationale, status, created_at)  -- status: pending|approved|rejected|executed|failed
action_executions  (id, proposal_id, executed_by, server_id, result jsonb, status, started_at, finished_at)
action_policies    (id, org_id, role, action, allow boolean)
audit_logs         (id, org_id, actor_type, actor_id, action, target jsonb, metadata jsonb, created_at)  -- append-only
api_keys           (id, org_id, name, key_hash, scopes, created_at, revoked_at)
```

Multi-tenancy: every tenant-scoped table carries `org_id`, and every query is
filtered by the requester's org. Consider PostgreSQL Row-Level Security as a
defense-in-depth layer once the app-level scoping is solid.

### 2.4 API surface (representative)

```text
# Auth & org
POST   /auth/login
POST   /auth/refresh
GET    /me
GET    /orgs/:id/members
POST   /orgs/:id/invites

# Servers & enrollment
POST   /servers                         -> returns one-time enrollment token
GET    /servers
GET    /servers/:id
POST   /agents/enroll                    -> agent exchanges client_id/secret for JWT
WS     /agents/connect                   -> persistent command channel (agent -> backend)

# Investigations (AI chat)
POST   /investigations                   -> { question, scope } -> run id
GET    /investigations/:id
GET    /investigations/:id/stream        -> SSE: relays Agent Engine reasoning + tokens
GET    /investigations

# Incidents
GET    /incidents?status=&severity=
POST   /incidents
GET    /incidents/:id                    -> incident + investigation + proposals + timeline
PATCH  /incidents/:id

# Change timeline (deploys, config changes, scaling) — POST from CI
GET    /events?server_id=&kind=&since=
POST   /events

# Remediation / actions
GET    /actions/pending
POST   /actions/:id/approve
POST   /actions/:id/reject
GET    /actions
GET    /actions/executions
GET    /policies
PUT    /policies                         -> { role, action, allow, auto_approve }

# Customer databases the Database agent may read (DSN is write-only)
GET    /db-connections
POST   /db-connections
DELETE /db-connections/:id

# Cost / capacity
GET    /insights/capacity

# Deployment facts for the UI (no secrets)
GET    /settings/llm
GET    /settings/platform

# Metrics / logs (scoped proxy)
GET    /servers/:id/metrics?query=<PromQL>
GET    /servers/:id/logs?query=<LogQL>

# Audit
GET    /audit

# Internal (Agent Engine only, service-auth, not internet-exposed)
POST   /internal/tools/dispatch          -> { server_id, tool, args } -> result
POST   /internal/investigations/:id/steps
GET    /internal/events                  -> change timeline for correlation
GET    /internal/db/connections          -> customer DBs (names only)
POST   /internal/db/query                -> read-only SELECT, backend holds the DSN
```

### 2.5 Command channel design

Remote Agents make an **outbound** WebSocket connection to the backend. This is
deliberate: customer servers never open an inbound port, which sidesteps NAT and
firewall pain and shrinks the attack surface.

- On connect, the agent authenticates with its enrollment JWT. With
  `AGENT_MTLS_REQUIRED=true` it must also present a certificate signed by
  `AGENT_TLS_CLIENT_CA_FILE`, checked at the upgrade.
- The backend tracks a map of `server_id -> live socket`.
- To run a command, the backend sends a `command` frame; the agent executes and
  streams back `result` / `chunk` / `done` frames.
- With `REDIS_URL` set, the gateway also joins a cluster-wide command bus: each
  instance publishes presence (`aiops:agent:loc:<server_id>`, TTL'd so a crashed
  instance's claim expires) and an instance that does not hold the socket
  routes the command to the one that does over pub/sub. Without Redis the
  gateway is single-instance and dispatch requires a local socket.

---

## 3. Service 2 — Agent Engine (Python / LangGraph)

The reasoning core. It receives a question + scope, gathers evidence, forms a
diagnosis, and (when warranted) proposes a remediation. It is stateless with
respect to infrastructure — it holds no server connections and no credentials
for the target servers; it asks the backend to act.

### 3.1 Why LangGraph

- Stateful graphs with explicit nodes/edges for a multi-step investigation
- First-class human-in-the-loop **interrupt** for the approval gate
- Clean multi-agent composition (sub-agents as nodes)
- Streaming of node transitions and tokens

### 3.2 Graph design

```text
        ┌──────────┐
        │  Planner  │  classify the question, pick a route, set scope
        └────┬─────┘
             │
   ┌─────────┼──────────┬───────────────┐
   ▼         ▼          ▼               ▼
Monitoring  Log        Database        (route depends on
 agent      agent       agent           question type)
   │         │          │
   └─────────┴──────────┘
             ▼
       ┌───────────┐
       │ Root cause │  correlate metrics + logs + events/deploys
       └─────┬─────┘
             ▼
       ┌────────────┐
       │ Remediation │  propose action (no execution)
       └─────┬──────┘
             ▼
       ┌──────────────────┐
       │  APPROVAL (interrupt) │  graph pauses; backend holds proposal
       └─────┬────────────┘
             ▼
       ┌───────────┐
       │ Execution  │  resumes only after human approve -> dispatch via backend
       └───────────┘
```

- **Planner / Router** decides which sub-agents to engage and the scope
  (which servers, what time window).
- **Monitoring agent** queries Prometheus (CPU, memory, disk, network,
  container health), finds offenders.
- **Log-analysis agent** queries Loki (nginx, docker, systemd, app logs),
  greps errors, correlates timestamps.
- **Database agent** runs read-only queries against a customer's own DBs
  (ClickHouse/MySQL/PostgreSQL) for "why did revenue drop" style questions.
- **Root-cause agent** consumes the gathered evidence + deploy/event timeline
  and produces a correlated diagnosis.
- **Remediation agent** emits a structured proposal — never executes:

```json
{
  "action": "restart_container",
  "target": { "server_id": "srv_123", "container": "api-prod" },
  "confidence": 0.91,
  "rationale": "OOM kills at 14:03 correlate with deploy at 14:01"
}
```

- **Approval gate.** Decided in favour of the simpler operating model (open
  question §11.2): the remediation node emits the proposal and the graph ends.
  The backend stores it as `pending`, evaluates the action policy, and
  dispatches on approval — it does not resume the graph. The engine therefore
  holds no run state, and a restart cannot strand an investigation mid-approval.

### 3.3 Tools

Two classes, matching the two data paths in §1:

```python
# Read-only telemetry — Agent Engine queries directly, no approval
query_metrics(server_id, promql, window)      # Prometheus
query_logs(server_id, logql, window)          # Loki
query_database(connection_id, sql)            # customer DB, read-only role

# Active — routed through backend /internal/tools/dispatch
get_processes(server_id)                       # safe, on-demand (read)
tail_logs(server_id, path, lines)              # safe, on-demand (read)
restart_container(server_id, container)        # MUTATING -> proposal + approval
restart_nginx(server_id)                       # MUTATING -> proposal + approval
clear_temp_files(server_id, path)              # MUTATING -> proposal + approval
scale_service(server_id, service, replicas)    # MUTATING -> proposal + approval
kill_process(server_id, pid)                   # MUTATING -> proposal + approval
```

Kubernetes adds `k8s_get_pods` (read), `k8s_rollout_restart` and
`k8s_scale_deployment` (mutating), served by an in-cluster agent using its own
ServiceAccount — see `infra/k8s/agent.yaml`.

Read tools may auto-run. Mutating tools can **only** be expressed as proposals;
the engine has no code path that executes them without going through the
backend approval flow. This is enforced structurally, not by prompt.

### 3.4 LLM provider abstraction

Abstract behind one interface so OpenAI / Anthropic / Gemini are swappable per
org or per environment:

```python
class LLMProvider(Protocol):
    def chat(self, messages, tools, stream) -> Iterator[Event]: ...
```

Keep model choice and keys in config; never hardcode a provider into graph
logic.

### 3.5 Streaming contract

The engine exposes `POST /investigate` returning an SSE stream of typed events:

```text
event: step      data: {"node":"monitoring","status":"running"}
event: tool_call data: {"tool":"query_metrics","args":{...}}
event: token     data: {"text":"CPU is pegged at 93% ..."}
event: proposal  data: {"action":"restart_container", ...}
event: done      data: {"summary":"..."}
```

The backend relays these to the frontend over its own SSE endpoint and persists
them as `investigation_steps`.

---

## 4. Service 3 — Frontend (React)

React + Vite (SPA behind auth — SSR buys little here; switch to Next only if you
later want marketing pages or RSC). TypeScript, Tailwind, shadcn/ui.

### 4.1 Screens

- **Dashboard** — connected servers with health rollup (healthy / warning /
  critical), recent incidents.
- **AI Chat / Investigation** — the core surface. Streams the reasoning trace
  live: which sub-agent is running, which tools were called, the diagnosis, and
  any proposed action inline.
- **Metrics Explorer** — charts (CPU/RAM/disk/load) via the backend PromQL
  proxy, plus a LogQL pane. Grafana is available as an opt-in extra
  (`npm run grafana`, :3001) for everything this view does not cover.
- **Incident Center** — incident detail with root cause and recommendations,
  linked to the investigation that produced it.
- **Action Approval Panel** — pending proposals with rationale + confidence and
  Approve / Reject. Nothing executes without a click here.
- **Audit Log** — filterable, read-only.
- **Settings** — servers/enrollment, members/roles, action policies, LLM
  provider.

### 4.2 State & realtime

- Server state via TanStack Query (caching, invalidation).
- Investigation stream consumed via `fetch` + `ReadableStream` and reduced into
  a per-run timeline component. Not `EventSource`: it cannot set an
  `Authorization` header, and the stream is bearer-authenticated.
- Live server health via the same SSE channel or short polling for MVP.

---

## 5. Remote Agent (deployable daemon — recommend Go)

A small static binary installed on each monitored server. Go is the natural
fit: one binary, no runtime to install, low footprint, easy to ship as `.deb`
or container.

```bash
# distribution options
sudo apt install aiops-agent
# or
docker run aiops-agent --enroll-token=<token>
```

### 5.1 Responsibilities

- Expose node + container metrics for Prometheus scrape (or push to a gateway)
- Ship logs to Loki (nginx, docker, systemd, app)
- Hold the outbound WebSocket to the backend command channel
- Execute **only whitelisted** commands received from the backend, stream
  results back

### 5.2 Enrollment & auth

On install the agent is given a one-time enrollment token. It exchanges
`client_id` + `client_secret` for a scoped JWT (rotate periodically; mTLS for
the enterprise tier). Credentials are revocable from the backend, which kills
the server's access immediately.

### 5.3 Hard safety boundary

The agent ships with a fixed allowlist of actions. It has **no** "run arbitrary
shell" capability. A command like `rm -rf /` is not representable — the
protocol only carries structured action names + typed args:

```json
{ "action": "restart_nginx" }      // valid
{ "action": "shell", "cmd": "..." } // rejected: not in allowlist
```

---

## 6. Supporting Infrastructure

| Component | Purpose |
|-----------|---------|
| **PostgreSQL** | Platform application data (owned by backend) |
| **Prometheus** | Metrics store; scrapes Remote Agents |
| **Loki** | Log aggregation from Remote Agents |
| **Grafana** | Embedded visualization (MVP); replace with custom later |
| **Redis** | Sessions, rate limiting, pub/sub for multi-instance command routing |

All of the above plus the three services and the local Remote Agent are defined
in the root `docker-compose.yml` (see Quick start). Prometheus/Loki/Grafana
configs live in `infra/`.

Note: ClickHouse / MySQL / PostgreSQL appear as *tools*, not platform storage —
they are the customer's own databases the Database agent queries (read-only) to
answer business-metric questions.

---

## 7. Cross-Cutting Concerns

### 7.1 RBAC

Roles: `owner`, `admin`, `engineer`, `viewer`. Permissions are checked at two
levels — route access (can you see incidents?) and **action authorization**
(can your role approve/execute *this specific action*?).

### 7.2 Action policy

A per-org policy matrix gates remediation by role and action:

```text
engineer  -> restart_container : allow
engineer  -> shell             : deny (and not representable anyway)
viewer    -> *                 : deny
```

Evaluated in the backend before any command is dispatched. A row may also carry
`auto_approve`, which pre-approves that action — see §7.4. Edit the matrix in
Settings → Action policy.

### 7.3 Audit

Every state-changing event — login, enrollment, investigation start, proposal,
approval, execution, policy change — appends an immutable `audit_logs` row.
Treat it as append-only; never update or delete.

### 7.4 The execution guarantee

State the invariant plainly and design to it: **no mutating action ever reaches
a server without (a) a stored proposal, (b) a passing policy check, and (c) an
explicit human approval recorded in the audit log.** Auto-remediation is
implemented exactly as that sentence allows: `action_policies.auto_approve` is
a pre-approval for one allowlisted action, and it runs through the same single
code path — proposal stored first, policy evaluated, execution recorded, audit
entry written as `proposal.auto_approved` with the policy id. If the
auto-execution cannot run, the proposal simply stays pending for a human.

Defence in depth on the agent side: a Remote Agent started with `--read-only`
registers no mutating handler at all, and each handler validates its own
arguments (protected pids, temp-file roots, DNS-1123 names, Swarm-only scaling).

---

## 8. End-to-End Flows

### 8.1 Read-only investigation ("Why is nginx returning 502?")

1. Frontend `POST /investigations` → backend creates run, calls Agent Engine
   `POST /investigate`, opens SSE relay to the frontend.
2. Planner routes to Log + Monitoring agents.
3. Log agent queries Loki → upstream timeout in nginx log. Monitoring agent
   queries Prometheus → `api-prod` container restarting.
4. Root-cause agent correlates: nginx 502 ← upstream timeout ← container
   restart loop.
5. Engine streams the trace + summary; backend persists steps and returns the
   diagnosis. No approval involved (all reads).

### 8.2 Remediation with approval

1. Investigation as above; Remediation agent proposes
   `restart_container(api-prod)` with confidence + rationale.
2. Graph hits the approval **interrupt**; backend stores a `pending` proposal
   and surfaces it in the Approval Panel.
3. Engineer clicks Approve → backend checks the action policy, writes an audit
   record, and dispatches the command over the WebSocket to the Remote Agent.
4. Agent executes the whitelisted action, streams the result back; backend
   records `action_executions` and resumes/closes the investigation.

---

## 9. Phased Roadmap

Each phase lists deliverables per service so the three repos move in lockstep.

### Phase 1 — MVP (≈3 weeks)

- **Backend:** auth, orgs/users, server registry + enrollment, WebSocket command
  channel, `POST /investigations` + SSE relay, Prometheus/Loki proxy, audit
  skeleton.
- **Agent Engine:** LangGraph skeleton, Planner + Monitoring agent, provider
  abstraction (one provider), `query_metrics`, streaming contract.
- **Frontend:** login, dashboard, AI chat with live streaming, basic metrics via
  embedded Grafana.
- **Remote Agent:** enrollment, metrics exposure, log shipping, WebSocket
  connect, read-only `get_processes` / `tail_logs`.
- **Milestone:** ask "why is CPU high?" and get a streamed, evidence-backed
  answer from a real connected server.

### Phase 2 — Diagnosis depth (≈2 weeks)

- Log-analysis agent + Root-cause correlation; incident creation from
  investigations; incident center UI; deploy/event timeline ingestion.
- Built: `logs` and `database` nodes behind planner routing, the
  `platform_events` timeline read back into root-cause, incidents opened from
  the stream (severity derived from the evidence, not the prose), incident
  center + detail UI.

### Phase 3 — Safe remediation (≈2 weeks)

- Remediation agent + proposal schema; approval interrupt; approval panel; the
  full dispatch → execute → audit path; whitelisted mutating actions on the
  Remote Agent.
- Built: `remediation` node emitting validated proposals, approval panel with
  execution history, and the five mutating agent handlers (Docker, systemd,
  temp files, signals) plus the Kubernetes pair.

### Phase 4 — Teams & scale (≈2 weeks)

- RBAC + action policies; multi-instance backend with Redis-routed command
  channel; multi-server correlation; audit log UI.
- Built: policy matrix UI, Redis presence + request/reply command routing,
  `scope.server_ids` fan-out in the monitoring and log nodes, audit log UI.

### Phase 5 — Advanced

- Kubernetes support; opt-in auto-remediation (as pre-approval policy);
  cost/capacity insights; mTLS enterprise enrollment.
- Built: in-cluster agent + manifest, `auto_approve` policies, the capacity
  read-model on the dashboard, and optional client-certificate enforcement on
  the agent channel.

---

## 10. Repository & Deployment Layout

Three services → either a monorepo with three packages or three repos. A
monorepo keeps the streaming/event contracts in sync; I'd start there.

```text
aiops-copilot/
  backend/           Node / Express / PG
  agent-engine/      Python / LangGraph
  frontend/          React / Vite
  remote-agent/      Go daemon
  infra/             docker-compose (dev), Prometheus + Loki + Grafana configs
  shared/            shared event/contract types (SSE event shapes, action enum)
```

Dev: a single `docker-compose` brings up Postgres, Redis, Prometheus, Loki,
Grafana, plus the three services and a sample Remote Agent against a throwaway
target container.

---

## 11. Key Decisions & Open Questions

Decisions made in this plan (flag if you want to revisit):

- **Express over NestJS** — per your choice. For a service this stateful, a
  modular structure (§2.2) matters; NestJS would give it for free, but Express
  is fine with discipline.
- **React + Vite over Next** — it's an authed SPA; SSR adds little now.
- **Go for the Remote Agent** — static binary, easy distribution, smallest
  attack surface.
- **Outbound WebSocket** command channel — no inbound ports on customer servers.
- **Telemetry read direct, active writes via backend** — fast reads, safe writes.

Open questions, and how they were answered in the build:

1. **Tool dispatch direction:** telemetry is read directly (Prometheus, Loki),
   active tools and customer-DB queries go through the backend. Revisit if you
   need every read audited too.
2. **Where the approval interrupt lives:** *resolved — the backend executes.*
   The graph ends at the proposal; no LangGraph interrupt, no checkpointer, no
   run to resume. See §3.2.
3. **Customer DB access:** *resolved — credentials live in the backend.* A DSN
   is stored per org in `db_connections`, never returned over the API and never
   sent to the engine; the engine asks the backend to run a statement, which is
   parsed for a single SELECT, run inside a `BEGIN READ ONLY` transaction with
   a statement timeout, and capped at 500 rows. Point it at a read-only role
   anyway.
4. **Multi-instance timing:** *resolved — opt-in via `REDIS_URL`.* See §2.5.

Still open:

- Query scoping in the metrics proxy is naive string injection. Before
  production, parse the PromQL/LogQL instead.
- `scale_service` covers Swarm only; plain compose has no replica count to set.
- Invites create a membership for an already-registered user; there is no email
  flow yet.
