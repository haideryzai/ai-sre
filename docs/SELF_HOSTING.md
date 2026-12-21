# Self-hosting

ai-sre runs as a Docker Compose stack: Postgres, Redis, Prometheus, Loki, the
backend, the agent engine, the frontend, and one bundled agent that watches the
host the stack runs on.

## Requirements

- Linux host with Docker and Compose v2. macOS/Windows with Docker Desktop work
  for trying it out, but the agent then measures Docker's Linux VM, not your OS.
- Outbound HTTPS to your LLM provider if you use `anthropic` or `openai`.
  `mock` needs no network and no key.

## Install

```bash
git clone git@github.com:haideryzai/ai-sre.git && cd ai-sre
./scripts/setup-env.sh
docker compose up -d --build
```

`setup-env.sh` creates `.env` (mode 600) and generates the four required secrets
(`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_AGENT_SECRET`,
`INTERNAL_API_SECRET`). It never overwrites a value you have set. Compose refuses
to start without them, and in production the backend refuses secrets that are
under 32 characters, look like placeholders, or are reused.

Rotating a JWT secret signs everyone out; rotating `JWT_AGENT_SECRET` also
disconnects agents until they re-authenticate.

Open <http://localhost:5173> and register. Set an LLM provider in `.env` for real
reasoning, then `docker compose up -d`.

## Exposing it beyond localhost

Every published port binds to `127.0.0.1`. **Do not simply set
`BIND_ADDR=0.0.0.0` on an internet-facing host.** Instead:

1. Put a TLS-terminating reverse proxy (Caddy, nginx, Traefik) in front of
   the frontend (5173) and backend (4000). The WebSocket path `/agents/connect`
   must be proxied with upgrade headers.
2. Set `CORS_ORIGINS` to your public origin(s).
3. Leave Postgres, Redis, Prometheus, the engine and Loki on loopback.
4. Agents on other servers need to reach the backend only (WSS), plus Loki if
   you ship their logs. Loki has **no authentication**; restrict it by firewall
   or VPN, and read [SECURITY_MODEL.md](SECURITY_MODEL.md).

There is no built-in TLS for browsers. Agents can use mTLS
(`AGENT_TLS_*`, [ARCHITECTURE.md §5.2](ARCHITECTURE.md)).

## Watching more servers

1. In the app, add a server; copy the one-time enrollment token.
2. On that server run the agent image with `--enroll-token` and `--backend-url`
   ([remote-agent/README.md](../remote-agent/README.md)).
3. Add the server's agent (`host:9101`) to `infra/prometheus/prometheus.yml` and
   reload Prometheus. This step is manual today; without it the server shows up
   but its metrics are not collected.

## Remediation actions

Mutating actions are available by default but require a proposal, a policy check
and a human approval. Set `AIOPS_READ_ONLY=true` to refuse them entirely on the
bundled agent. Container actions additionally need the Docker socket mount in
`docker-compose.yml`, which is commented out because it is root-equivalent.

## Optional Grafana

`npm run grafana` starts Grafana on <http://localhost:3001>. It is not used by
the app. (Grafana is AGPL-licensed; ai-sre runs it as an unmodified container.)

## Upgrade

```bash
git pull
docker compose up -d --build        # migrations run in the `migrate` service
```

Check that every service is on the new image (`docker compose ps`,
`docker compose images`). Recreate a stale one with
`docker compose up -d --force-recreate --no-deps <service>`.

## Back up

- Postgres holds everything that matters: `docker compose exec -T postgres pg_dump -U aiops aiops > backup.sql`.
- Prometheus and Loki data are telemetry history; back them up only if you want it.
- Keep `.env` safe. Without the same secrets, issued tokens stop working.

## Redis

Pinned to `redis:7.2-alpine`, the last BSD-licensed line. Newer Redis releases
are source-available, not open source. The data volume is `redis_data_72`; it
holds only transient routing keys.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `required variable JWT_… is missing` | Run `./scripts/setup-env.sh`. |
| Backend exits "Refusing to start … weak secrets" | A secret is short, a placeholder, or duplicated. Regenerate. |
| `port is already allocated` | Set `POSTGRES_PORT` / `REDIS_PORT` etc. in `.env`. |
| Answers look generic | `LLM_PROVIDER=mock`. Set a real provider. |
| Metrics for another server are empty | Its target is not in `prometheus.yml` (above). |
| Disk numbers look wrong on a Mac | The agent sees Docker's VM. Only host-shared mounts report the Mac's disk. |
| A container is on an old image after `up --build` | Force-recreate that service. |
