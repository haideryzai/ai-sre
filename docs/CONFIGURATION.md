# Configuration

Set values in the root `.env` (read by Docker Compose). `./scripts/setup-env.sh`
creates it. Variables not listed here are internal to the compose file.

## Required secrets

| Variable | Purpose |
|---|---|
| `JWT_ACCESS_SECRET` | Signs user access tokens (15 min). |
| `JWT_REFRESH_SECRET` | Signs refresh tokens (30 days). |
| `JWT_AGENT_SECRET` | Signs agent session tokens (24 h). |
| `INTERNAL_API_SECRET` | Authenticates the agent engine to the backend, and back. |

In production each must be ≥ 32 characters, not a placeholder, and distinct from
the others; otherwise the backend exits. `ALLOW_INSECURE_DEFAULTS=true` downgrades
that to a warning for throwaway demos only.

## Network

| Variable | Default | Purpose |
|---|---|---|
| `BIND_ADDR` | `127.0.0.1` | Interface for the frontend and backend ports. |
| `LOKI_BIND_ADDR` | `127.0.0.1` | Interface for Loki (unauthenticated). |
| `CORS_ORIGINS` | empty (any) | Comma-separated allowed browser origins. Set it when exposed. |
| `FRONTEND_PORT` `BACKEND_PORT` `POSTGRES_PORT` `REDIS_PORT` `PROMETHEUS_PORT` `LOKI_PORT` `AGENT_ENGINE_PORT` `GRAFANA_PORT` | 5173 4000 5432 6379 9090 3100 8000 3001 | Host ports. |

## LLM

| Variable | Default | Purpose |
|---|---|---|
| `LLM_PROVIDER` | `mock` | `mock`, `anthropic` or `openai`. If a real provider fails, the engine falls back to `mock`. |
| `LLM_MODEL` | | Model name for Anthropic. |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `OPENAI_MODEL` | | Provider credentials. Never logged. |

## Behaviour

| Variable | Default | Purpose |
|---|---|---|
| `VERIFY_SETTLE_SECONDS` | `45` | Wait after an approved action before re-measuring. |
| `LOG_LEVEL` | `info` | Backend log level. |
| `JWT_ACCESS_TTL` `JWT_REFRESH_TTL` `JWT_AGENT_TTL` | 900 / 2592000 / 86400 | Token lifetimes in seconds (backend env). |

## Local agent

| Variable | Purpose |
|---|---|
| `LOCAL_SERVER_NAME` | Display name of the bundled agent's server. |
| `AIOPS_ENROLL_TOKEN` | For an agent on a *different* server only. |
| `AIOPS_READ_ONLY` | `true` refuses all mutating actions on this agent. |
| `AIOPS_TEMP_PATHS` | Roots `clear_temp_files` may delete from. |
| `AGENT_TLS_CERT_FILE` `AGENT_TLS_KEY_FILE` `AGENT_TLS_CLIENT_CA_FILE` `AGENT_MTLS_REQUIRED` | Backend-terminated TLS with agent client certificates. |
