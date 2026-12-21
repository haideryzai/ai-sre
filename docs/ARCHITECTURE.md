# ai-sre — Architecture

How ai-sre is put together, why, and what is and is not built today. For setup
see [SELF_HOSTING.md](SELF_HOSTING.md); for the threat model see
[SECURITY_MODEL.md](SECURITY_MODEL.md); for variables see
[CONFIGURATION.md](CONFIGURATION.md). Section numbers are stable: source
comments cite them (`docs/ARCHITECTURE.md §7.4`).

ai-sre is a self-hosted AI SRE: ask a question about your servers in plain
language and an agent investigates real telemetry, shows the evidence it used,
ranks competing explanations, and — only with explicit human approval —
executes a fixed allowlist of remediations.

Two properties shape everything below:

1. **Evidence before explanation.** Every observation is recorded by code with
   the query that produced it; the model may cite evidence but not author it,
   and anything it could not measure is reported as not measured (§3.6).
2. **The backend is the only authority.** The model can propose; the backend
   validates, authorises, audits and dispatches (§7.4).

---

## 0. Terminology (read this first)

The word "agent" would otherwise mean two different things. This document keeps
them strictly separate:

| Term | What it is | Language | Where it runs |
|------|-----------|----------|---------------|
| **Backend** | API gateway, auth, RBAC, policy, audit, command dispatch, DB owner | Node / Express / PostgreSQL | Platform infra |
| **Agent Engine** | The AI reasoning service — multi-agent LangGraph workflow | Python | Platform infra |
| **Frontend** | Web UI | React | Browser |
| **Remote Agent** | A small daemon installed on each *monitored* server | Go | Monitored servers |

The **three core services** are Backend, Agent Engine, Frontend. The **Remote
Agent** is a separate binary (built from `remote-agent/`); the security model
depends on it, so it is documented in full in §5.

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
                 │  • Hypotheses / RCA   │    │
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
   Remote agents expose node metrics (CPU, memory, disk, network, load) that
   Prometheus scrapes, and ship configured log files to Loki. The Agent Engine
   reads telemetry by querying Prometheus (PromQL) and Loki (LogQL) directly. No
   approval needed — it's all read-only — and every query is rewritten to carry
   `server_id="<id>"` before it runs (`agent-engine/app/tools/scope.py`; the
   backend proxy uses the same rules in `backend/src/metrics/scope.ts`).
   Container-level metrics are not collected today (§9).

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

### 2.2 Module structure

Express, kept modular so a stateful service doesn't rot:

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
investigation_steps(id, investigation_id, type, content jsonb, created_at)  -- streamed trace: step,
                           -- tool_call, tool_result, evidence, hypotheses, incident, proposal
tool_calls         (...)  -- created by migration 0001 but not written to yet; tool activity
                           -- is persisted as investigation_steps (types tool_call / tool_result)
incidents          (id, org_id, title, severity, status, root_cause, investigation_id, created_at)
remediation_proposals
                   (id, org_id, investigation_id, action, target jsonb,
                    confidence, rationale, status, created_at)  -- status: pending|approved|rejected|executed|failed
action_executions  (id, proposal_id, executed_by, server_id, result jsonb, status, started_at, finished_at)
action_policies    (id, org_id, role, action, allow boolean)
audit_logs         (id, org_id, actor_type, actor_id, action, target jsonb, metadata jsonb, created_at)  -- append-only
api_keys           (id, org_id, name, key_hash, scopes, created_at, revoked_at)  -- reserved; no API yet
platform_events    (id, org_id, server_id, kind, summary, created_at ...)  -- deploy/config/scale timeline
db_connections     (id, org_id, name, engine, dsn, revoked_at ...)         -- customer DBs; dsn never returned
refresh_tokens     (id, user_id, token_hash, expires_at, revoked_at)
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
POST   /servers/:id/credentials/rotate  -> revoke all credentials, mint a new one-time enrollment token
POST   /servers/:id/credentials/revoke  -> revoke all credentials; the live socket is closed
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
POST   /internal/tools/dispatch          -> { org_id, server_id, tool, args } -> result
                                           (read-only tools only; server must belong to org_id)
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

- Explicit nodes and edges for a multi-step investigation, so the route is
  inspectable rather than an opaque agent loop
- Clean composition of specialised nodes (monitoring, logs, database, …)
- Streaming of node transitions and tokens (`stream_mode="custom"`)

LangGraph's human-in-the-loop *interrupt* is deliberately **not** used: the
approval gate lives in the backend (§3.2, §7.4).

### 3.2 Graph design

```text
        ┌──────────┐
        │  Planner  │  classify the question, pick a route, set scope
        └────┬─────┘
             ▼
        ┌──────────┐
        │ Monitoring │  CPU / memory / disk from Prometheus (always runs)
        └────┬─────┘
             ▼
        [ Logs ]  →  [ Database ]       only when the question calls for them
             ▼
        ┌────────────┐
        │ Hypotheses  │  read the change timeline, propose competing
        └────┬───────┘  explanations, validate + score them with code
             ▼
        ┌────────────┐
        │ Root cause  │  write the diagnosis from the evidence and scored
        └────┬───────┘  hypotheses; open an incident if warranted
             ▼
        ┌────────────┐
        │ Remediation │  propose one allowlisted action (never executes)
        └────────────┘
```

- **Planner** routes by keyword today (logs for "error/502/crash…", database
  for business words). It is not LLM-driven; a model-driven planner that picks
  tools per question is planned (§9).
- **Monitoring** runs a fixed set of saturation queries per server in scope.
- **Logs** reads error-shaped lines from Loki and collapses them into counted
  patterns.
- **Database** runs one model-written, read-only `SELECT` against the org's
  registered PostgreSQL database, through the backend (§11.3). Only PostgreSQL
  is implemented.
- **Hypotheses** and **Root cause** are described in §3.6.
- **Remediation** emits a structured proposal — never executes:

```json
{
  "action": "restart_container",
  "target": { "server_id": "<uuid>", "container": "api-prod" },
  "confidence": 0.62,
  "rationale": "..."
}
```

  The engine overwrites `target.server_id` with the server it investigated, and
  the backend independently checks that the action is an allowlisted mutation
  and that the server belongs to the org before storing it (§7.4).

- **Approval gate.** The remediation node emits the proposal and the graph
  ends. The backend stores it as `pending`, evaluates the action policy, and
  dispatches on approval. The engine holds no run state, so a restart cannot
  strand an investigation mid-approval.

### 3.3 Tools

Two classes, matching the two data paths in §1:

```python
# Read-only telemetry — Agent Engine queries directly, no approval
query_metrics(server_id, promql, window)      # Prometheus
query_logs(server_id, logql, window)          # Loki
query_database(connection_id, sql)            # customer PostgreSQL, via the backend (read-only)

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

`query_metrics` / `query_logs` refuse any query they cannot scope to the one
server being investigated (a query that names `server_id`, `org_id` or
`__name__` is rejected, not rewritten).

Read tools may auto-run. Mutating tools can **only** be expressed as proposals;
the engine has no code path that executes them without going through the
backend approval flow. This is enforced structurally, not by prompt.

### 3.4 LLM provider abstraction

One small interface (`agent-engine/app/providers/base.py`):

```python
class LLMProvider(Protocol):
    def stream(self, system: str, prompt: str) -> AsyncIterator[str]: ...
    async def complete(self, system: str, prompt: str) -> str: ...
```

Implementations: `anthropic`, `openai`, and `mock`. The provider and model come
from `LLM_PROVIDER` / `LLM_MODEL`; no graph logic names a provider. If the
selected provider has no API key the engine **falls back to the mock provider**
(it still queries real Prometheus, but the prose is canned) so a fresh install
boots — the Settings page and the engine log both say when this is happening.

Everything that originates on a monitored host (log lines, process names, event
text, database rows) is wrapped in a delimiter with a per-call random id and
the system prompts instruct the model to treat it as data
(`agent-engine/app/graph/untrusted.py`). This is a mitigation, not a boundary:
the controls that matter are in the backend (§7).

### 3.5 Streaming contract

The engine exposes `POST /investigate` returning an SSE stream of typed events:

```text
event: step      data: {"node":"monitoring","status":"running"}
event: tool_call data: {"tool":"query_metrics","args":{...}}
event: tool_result data: {"tool":"query_metrics","ms":7,"ok":true}
event: evidence  data: {"id":"E3","source":"prometheus","query":"…","observation":"…","signal":"normal", ...}
event: hypotheses data: {"hypotheses":[{"id":"H1","statement":"…","confidence":{"label":"medium",…}}],"limitations":[…]}
event: token     data: {"text":"Disk space is healthy [E3] ..."}
event: incident  data: {"title":"…","severity":"major"}
event: proposal  data: {"action":"restart_container", ...}
event: done      data: {"summary":"..."}
```

The authoritative types are in `shared/src/index.ts` (mirrored in
`frontend/src/types.ts` and `agent-engine/app/contracts.py`).

The backend relays these to the frontend over its own SSE endpoint and persists
them as `investigation_steps`.

### 3.6 Evidence and hypotheses

This is what separates an investigation from a chatbot.

**Evidence.** Every tool result becomes an item (`agent-engine/app/evidence.py`):

| field | meaning |
| --- | --- |
| `id` | `E1`, `E2`, … stable within the investigation |
| `source` | `prometheus`, `loki`, `timeline`, `database` |
| `server_id`, `service` | what it describes |
| `time_range` | the instant (`at`) or window it covers |
| `query` | the exact scoped query / reference used |
| `observation` | one sentence **written by code** from the data |
| `signal` | `elevated` (≥ warning threshold), `normal`, `info`, or `unavailable` |
| `limitations` | what this evidence cannot tell you |

If a query fails, returns nothing, or is refused, the item is `unavailable` —
never silently zero. Mount types that indicate a host-shared folder inside a
VM or container (`fakeowner`, `virtiofs`, …) add an explicit limitation, because
their usage figure describes the host's disk, not the folder.

**Hypotheses.** The model proposes up to four competing explanations and cites
evidence ids. Code (`agent-engine/app/hypotheses.py`) then:

- drops citations to evidence that does not exist;
- ignores supporting citations whose signal is not abnormal (a "disk filling up"
  hypothesis cannot be supported by a `normal` disk reading);
- derives a label — `high`, `medium`, `low` or `unsupported` — and a 0–1
  estimate from the signals of the cited evidence.

The estimate ranks hypotheses. It is **a heuristic, not a calibrated
probability**, and is labelled as such everywhere it is shown.

**Diagnosis.** The final text must cite `[E#]` for each factual claim, must say
"no cause could be established" when every hypothesis is unsupported, must not
invent causes, growth rates or configuration problems, and ends with a
"Not measured" list built from the limitations. The prompt enforces this; the
parts that matter for trust (observations, citation validity, confidence) are
computed by code and covered by tests (`agent-engine/tests/`).

---

## 4. Service 3 — Frontend (React)

React + Vite single-page app behind auth. TypeScript, Tailwind CSS, TanStack
Query, React Router.

### 4.1 Screens

- **Dashboard** — connected servers with health rollup (healthy / warning /
  critical), recent incidents.
- **AI Chat / Investigation** — the core surface. Streams the trace live: which
  node is running, which tools were called, each **evidence card** (source,
  query, observation, signal), the **ranked hypotheses** with their citations and
  a "Not measured" list, the diagnosis, and any proposed action inline.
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
- Server health is read by polling; there is no push channel for it yet.

---

## 5. Remote Agent (deployable daemon — recommend Go)

A small static Go binary installed on each monitored server: one binary, no
runtime, low footprint. Today it is built from source (`remote-agent/`) or as a
container image (`remote-agent/Dockerfile`, tagged `aiops/remote-agent:dev` by
the root compose file). There is no published package or registry image yet.

```bash
# on the monitored server, with the one-time token shown when you add the server
docker run -d --pid=host -v /var/log:/var/log:ro aiops/remote-agent:dev \
  --backend-url=http://<ai-sre-host>:4000 --loki-url=http://<ai-sre-host>:3100 \
  --enroll-token=enroll_xxx
```

Metrics from an additional server are scraped only once its `:9101` address is
added to `infra/prometheus/prometheus.yml`; target discovery per enrolled
server is not built (§9). Read [SECURITY_MODEL.md](SECURITY_MODEL.md) before
exposing the backend or Loki beyond a trusted network.

### 5.1 Responsibilities

- Expose node + container metrics for Prometheus scrape (or push to a gateway)
- Ship logs to Loki (nginx, docker, systemd, app)
- Hold the outbound WebSocket to the backend command channel
- Execute **only whitelisted** commands received from the backend, stream
  results back

### 5.2 Enrollment & auth

On install the agent is given a one-time enrollment token. It exchanges it for
durable `client_id` + `client_secret`, which mint a short-lived scoped JWT
(refreshed every 12 h). Optional mTLS (`AGENT_MTLS_REQUIRED`) adds a client
certificate check at the WebSocket upgrade.

Credentials can be **rotated** (all credentials revoked, a new one-time token
minted) or **revoked** from the backend (`POST /servers/:id/credentials/…`).
Because a signed JWT outlives revocation, the backend re-checks the credential
on every WebSocket upgrade, and closes the live socket on rotate/revoke. With
Redis multi-instance routing, a socket held by a *different* backend instance
is not closed until it reconnects (the reconnect is refused).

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
| **Grafana** | Optional, off by default (`npm run grafana`); not used by the app |
| **Redis** | Presence + pub/sub for multi-instance command routing (the backend runs without it) |

All of the above plus the three services and the local Remote Agent are defined
in the root `docker-compose.yml` (see [SELF_HOSTING.md](SELF_HOSTING.md)).
Prometheus/Loki/Grafana configs live in `infra/`.

Note: a customer's PostgreSQL database appears as a *tool*, not platform
storage — it is what the Database agent queries (read-only, through the
backend) to answer business-metric questions. Other engines are not supported.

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

### 7.5 Closed-loop verification

"The command exited 0" and "the problem is gone" are different facts, so they
are stored separately. `action_executions.status` records what the agent
reported. `action_verifications` records what fresh telemetry says.

1. Before dispatch, the backend reads CPU, memory, disk and agent liveness for
   the server from Prometheus (tenant-scoped like every other query) and stores
   the *before* snapshot. Failure to read it never blocks the action.
2. If the agent reports success, a timer fires after `VERIFY_SETTLE_SECONDS`;
   the backend takes the *after* snapshot. Pending verifications survive a
   backend restart (they are resumed at startup).
3. `computeVerdict` (pure, `backend/src/actions/verdict.ts`) compares the two.
   A signal counts as abnormal at or above 70%; changes under 5 points are
   noise.

| Verdict | Meaning |
|---|---|
| `resolved` | Everything abnormal before is below 70% now. |
| `improved` | Lower by 5+ points, but still abnormal. |
| `unchanged` | Within noise. |
| `worse` | An abnormal metric rose 5+ points, or a healthy one crossed 70%. |
| `inconclusive` | Nothing was abnormal before, so telemetry cannot show it helped. |
| `unavailable` | The server stopped reporting, or no metric could be read. Never counted as recovery. |
| `not_run` | The action failed or could not be dispatched. Nothing is verified. |

On a verified `resolved`, a linked open incident moves to `mitigated`, not
`resolved`: closing an incident stays a human decision. On `not_run` the
original evidence is kept and **no alternative action is taken** — a new
proposal needs a new investigation and a new approval.

Limits: the check is host-level. It cannot tell that a particular container or
endpoint recovered, and a metric that was normal before can never be "fixed".
The verdict is a measurement, not proof of causation: something else may have
changed in the settle window.

---

## 8. End-to-End Flows

### 8.1 Read-only investigation ("Why is nginx returning 502?")

1. Frontend `POST /investigations` → backend creates the run, calls the Agent
   Engine `POST /investigate`, and relays its SSE stream to the frontend.
2. Planner routes to Monitoring + Logs.
3. Each query becomes an evidence item (E1, E2, …) with its scoped query and a
   code-written observation. A failed or empty query is recorded as
   unavailable.
4. The Hypotheses node proposes competing explanations citing those ids; code
   validates the citations and derives confidence.
5. Root cause writes the cited diagnosis and a "Not measured" list. The backend
   persists every step. No approval is involved — all reads.

### 8.2 Remediation with approval

1. Investigation as above; Remediation agent proposes
   `restart_container(api-prod)` with confidence + rationale.
2. The graph ends at the proposal; the backend validates it (allowlisted
   mutation, server in the org), stores it as `pending`, and surfaces it in the
   Approval Panel.
3. Engineer clicks Approve → backend checks the action policy, writes an audit
   record, and dispatches the command over the WebSocket to the Remote Agent.
4. Agent executes the whitelisted action, streams the result back; backend
   records `action_executions` and the proposal becomes `executed` or `failed`.
   **Today that status reflects the agent's return value only.** Re-measuring
   telemetry afterwards to confirm the problem is actually gone is not built
   yet (§9).

---

## 9. Status and roadmap

What is built, what is partial, what is not. This is the honest list; nothing
here is marked done unless it exists and has tests or a documented manual check.

**Built**

- Auth, orgs, roles; server registry; enrollment, rotation and revocation of
  agent credentials; optional mTLS on the agent channel.
- Outbound WebSocket command channel with an allowlist-only Go agent; Redis
  routing across backend instances (opt-in).
- Investigation pipeline with evidence items, scored hypotheses, cited
  diagnosis and "Not measured" limits (§3.6), streamed to the UI.
- Incidents opened from investigations (severity derived from evidence), change
  timeline ingestion (`POST /events`), read-only customer-PostgreSQL queries.
- Remediation: validated proposals, approval panel, action policies by role,
  opt-in `auto_approve` pre-approval, per-action execution history, audit log.
- Kubernetes agent and manifest (`infra/k8s/agent.yaml`) — implemented, but
  not exercised in CI.
- Tenant-scoped PromQL/LogQL (proxy and engine), prompt-injection hygiene,
  execution-time re-authorisation, per-action timeouts and output caps.
- Closed-loop verification (§7.5): a CPU/memory/disk snapshot before each
  approved action, a second one after a settle period (`VERIFY_SETTLE_SECONDS`,
  default 45), and a recorded verdict. Covered by unit and integration tests;
  not yet exercised against a real failing service.

**Partial**

- Dashboard health states come from the agent's last-seen status and the
  capacity read-model; configurable thresholds and trend views are not built.
- The planner is keyword-based and the monitoring queries are fixed; the model
  does not yet choose which tools to call.
- Metrics cover the host (CPU, memory, disk, network, load). Container-level
  metrics and container logs are not collected, so crash loops of individual
  containers cannot be diagnosed from telemetry yet.

**Not built**

- A structured incident timeline view that replays an investigation.
- Per-server Prometheus target discovery (extra servers need a manual target).
- Authenticated log ingestion: Loki accepts writes from anyone who can reach it
  (see [SECURITY_MODEL.md](SECURITY_MODEL.md)).
- A macOS or Windows agent: the collector reads `/proc`, so on a Mac the agent
  describes Docker Desktop's Linux VM, not macOS.
- Published packages or registry images; a one-command demo with injected
  failures (see [DEMO.md](DEMO.md) for what exists).

---

## 10. Repository & Deployment Layout

A monorepo keeps the streaming/event contracts in sync across the three services
and the agent.

```text
ai-sre/
  backend/           Node / Express / PG
  agent-engine/      Python / LangGraph
  frontend/          React / Vite
  remote-agent/      Go daemon
  infra/             Prometheus, Loki, optional Grafana, Kubernetes agent manifest
  docs/              architecture, self-hosting, configuration, security, demo
  shared/            shared event/contract types (SSE event shapes, action enum)
```

A single `docker compose up -d --build` brings up Postgres, Redis, Prometheus,
Loki, the three services and a local Remote Agent. Grafana is opt-in.

---

## 11. Key decisions & open questions

Decisions:

- **Express over NestJS** — for a service this stateful the modular structure in
  §2.2 matters; Express is fine with discipline.
- **React + Vite over Next** — an authenticated SPA gains little from SSR.
- **Go for the Remote Agent** — static binary, easy distribution, small attack
  surface.
- **Outbound WebSocket** command channel — no inbound ports on monitored
  servers.
- **Telemetry read directly, active actions via the backend** — fast reads,
  safe and auditable writes.
- **Code, not the model, writes observations and scores confidence** — so the
  parts a reader must trust cannot be hallucinated.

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

- `scale_service` covers Swarm only; plain compose has no replica count to set.
- Invites create a membership for an already-registered user; there is no email
  flow yet.
- Loki and Prometheus are unauthenticated; ingest is not bound to an agent
  identity (§9, SECURITY_MODEL.md).
- The backend's rate limiter is in-process; it is not shared across instances.
- The model-driven planner (§9). Verification covers host CPU, memory and disk only; it cannot confirm that a specific container or endpoint recovered.
