# ai-sre

A self-hosted AI SRE copilot. Ask a question about a server in plain language
("why is disk filling up?", "is nginx healthy?"). ai-sre gathers evidence from
that server's metrics and logs, proposes hypotheses it scores against the
evidence, and says what it could **not** measure. If a fix is warranted it
proposes one, and nothing runs until a person approves it. After an approved
action runs, ai-sre re-measures and reports whether the problem went away.

> **Status: pre-1.0, no license applied yet.** It works end to end on a single
> Linux host and is tested, but it is early. See [what is and isn't built](docs/ARCHITECTURE.md#9-status-and-roadmap)
> before relying on it. Until a license is added, the code is "all rights
> reserved" by default, whatever the repository's visibility.

## What makes it different

- **Evidence first.** Every observation is written by code, not the model:
  numbered (`E1`…), with the query, time range, and limitations. The model may
  cite evidence; it cannot invent it. Citations that don't exist are dropped.
- **Hypotheses are scored, not asserted.** Each is `high`, `medium`, `low` or
  `unsupported` from the evidence it cites. Confidence is a heuristic, not a
  calibrated probability.
- **It says what it didn't measure.** Every answer ends with a "Not measured"
  list, so absence of evidence is not presented as evidence of absence.
- **Nothing mutates without approval.** A stored proposal, a passing policy
  check, and a recorded approval are all required, enforced in the backend
  rather than the model ([guarantee](docs/ARCHITECTURE.md#74-the-execution-guarantee)).
- **Closed loop.** After an approved action, CPU/memory/disk are re-measured
  and a verdict (`resolved`, `improved`, `unchanged`, `worse`, …) is recorded.
  A zero exit code alone is never reported as recovery.
- **Treats logs as hostile input.** Log lines and tool output reach the model
  inside a randomised envelope with an explicit notice. This reduces
  prompt-injection risk; it is a mitigation, not a boundary.

## Quick start

Requires Docker with Compose v2.

```bash
git clone git@github.com:haideryzai/ai-sre.git && cd ai-sre
./scripts/setup-env.sh          # creates .env with strong random secrets
docker compose up -d --build
```

Open <http://localhost:5173>, register (each registration creates its own
organization), and ask a question. The bundled agent registers itself as the
local server, so there is nothing to enroll.

By default the LLM provider is `mock` (canned reasoning over **real**
telemetry). For real reasoning set `LLM_PROVIDER=anthropic` and
`ANTHROPIC_API_KEY` (or `openai` and `OPENAI_API_KEY`) in `.env` and run
`docker compose up -d`.

Everything binds to `127.0.0.1`. To expose it, read
[Self-hosting](docs/SELF_HOSTING.md) first.

### Know this before you trust a number

- **Linux only.** The agent reads `/proc`. On Docker Desktop for **Mac or
  Windows** it measures Docker's Linux VM, not your laptop's OS. Disk fullness
  for host-shared mounts is the host's, but CPU, memory and processes are the
  VM's. There is no macOS or Windows collector.
- **Host-level telemetry.** There are no per-container metrics or container
  logs yet, so a single crash-looping container cannot be diagnosed from
  telemetry.
- **One Prometheus target.** Additional servers can run the agent and appear in
  the app, but their metrics are not scraped until you add a Prometheus target.

## Documentation

| | |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data model, investigation graph, evidence model, status |
| [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) | Install, expose, upgrade, back up, troubleshoot |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every environment variable |
| [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md) | Trust boundaries, what is enforced, known gaps |
| [docs/DEMO.md](docs/DEMO.md) | A reproducible demo and its honest limits |
| [remote-agent/README.md](remote-agent/README.md) | The Go agent and its action allowlist |
| [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md) | Project policies |

## Components

| Component | Stack | Role |
|---|---|---|
| `backend/` | Node, Express, Postgres | Auth, RBAC, policy, approvals, audit, verification; the only authority |
| `agent-engine/` | Python, LangGraph | Investigation pipeline; has no direct access to servers |
| `frontend/` | React, Vite | Chat, evidence, approvals, incidents |
| `remote-agent/` | Go | Per-server collector and allowlisted action executor |
| `infra/` | Prometheus, Loki | Telemetry (Grafana is optional: `npm run grafana`) |

## Development

```bash
npm install
npm run infra:up                      # postgres, redis, prometheus, loki
npm -w backend run dev
npm -w backend test                   # unit tests
npm -w backend run test:integration   # needs Docker; starts a throwaway Postgres
cd agent-engine && pip install -r requirements.txt -r requirements-dev.txt && pytest
```

Go tests read `/proc`; run them on Linux (`docker run --rm -v "$PWD/remote-agent":/src -w /src golang:1.24 go test ./...`).
See [CONTRIBUTING.md](CONTRIBUTING.md).
