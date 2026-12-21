# Public release audit

**Status: NOT approved for release.** Nothing has been pushed, tagged,
published, or had its visibility changed by this work. Items marked **Fixed**
are changes in the working tree (uncommitted until you commit them). Items
marked **Open** need a decision or action from you.

Method: working-tree and full-history pattern scans (provider keys, cloud keys,
tokens, private keys, private hostnames/IPs, tracked `.env` files), manual
review of compose/config/CI, and a dependency-license review. Pattern scans are
not entropy-based; `gitleaks`/`trufflehog` were not available, so **run one
before release** (see Required actions).

## 1. Critical findings

| # | Finding | Status |
|---|---|---|
| C1 | **The GitHub repository is already PUBLIC** (`haideryzai/ai-sre`) with 19 commits, while this audit says it is not ready. Anything in the history is already exposed. | **Open.** Decide whether to make it private until the required actions are done. I cannot change visibility. |
| C2 | Compose published Postgres (`aiops/aiops`), Redis (no password), Prometheus, Loki, backend, engine and Grafana on **all interfaces**. | **Fixed.** All bind to `127.0.0.1`; frontend/backend widen only via `BIND_ADDR`. |
| C3 | Compose fell back to `dev-*-secret-change-me` JWT/internal secrets, so a default deploy had publicly known signing keys. | **Fixed.** Secrets are required; `scripts/setup-env.sh` generates them; the backend refuses weak, placeholder or reused secrets in production. |
| C4 | Loki ingest is unauthenticated and the `server_id` label is client-supplied: anyone who can reach Loki can inject fake evidence for any server. | **Open** (documented in `docs/SECURITY_MODEL.md`). Loki is now loopback-only by default; real fix is authenticated ingest bound to agent identity. |
| C5 | CORS was open to any origin. | **Partly fixed.** `CORS_ORIGINS` restricts it; unset still means any origin. |
| C6 | Registration is open: anyone reaching the backend can create an organization. | **Open.** Needs a signup switch before any public instance. |

## 2. Secrets and sensitive data

- No `.env` file is tracked; only three `.env.example` files, with empty secrets.
  `.gitignore` covers `.env`.
- No key-shaped strings (Anthropic/OpenAI/AWS/GitHub/Slack tokens, private
  keys) in the working tree or any commit diff.
- No private infrastructure strings (the VPS address, hostnames, domains) in
  the working tree or history.
- The local `.env` holds a real Anthropic API key. It is git-ignored and was
  never committed. **If it has ever been pasted anywhere shared, rotate it.**
- The compose Postgres credentials are `aiops/aiops`; acceptable only because
  the port is now loopback-only. Change them for any shared host.

## 3. Git history

- 19 commits, single author. Every commit carries `haider@advergic.com`. This
  is personal data in a public repository; rewriting history to anonymise it
  would change every commit hash and is **your decision**.
- No force-push, secret removal, or rewriting was done.
- If you want a clean slate instead of rewriting, publish from a fresh
  repository with a squashed initial commit.

## 4. Licensing

- **Fixed:** the project is now Apache-2.0 (`LICENSE`, `NOTICE`, uncommitted).
  Until it is committed and pushed, the public repo is still all-rights-reserved.
- **Rationale for Apache-2.0:** It permits commercial use, adds
  an explicit patent grant (relevant for infrastructure tooling and
  contributions), and is compatible with every dependency here. MIT is simpler
  and also fine. Choose AGPL-3.0 only if you want to prevent others offering a
  hosted version without sharing changes. You chose Apache-2.0.
  `NOTICE` carries `Copyright 2026 Haider Zaman`; change it if the copyright
  holder should be different (e.g. a company).
- Dependencies: npm packages are MIT/ISC/Apache/BSD/0BSD plus MPL-2.0
  (`lightningcss`, file-level copyleft, fine). Python deps are MIT/Apache/BSD.
  The Go dependency (gorilla/websocket) is BSD. The six unlicensed npm entries
  are this repo's own workspace packages.
- **Redis:** `redis:7` had resolved to 7.4, which is *not* open-source licensed
  (RSALv2/SSPL). **Fixed:** pinned to `redis:7.2-alpine` (BSD).
- **Grafana and Loki are AGPL-3.0.** They run as separate, unmodified containers
  and are not linked into ai-sre; this is normally fine, but say so in any
  distribution notes. Grafana is opt-in.
- Docker images pulled at runtime carry their own licences; `docker compose`
  does not redistribute them.

## 5. Deployment blockers

- **Fixed:** unpinned `:latest` for Prometheus, Loki and Grafana → pinned
  (`v3.17.0`, `3.7.11`, `13.4.0`).
- **Open:** no TLS for browsers. Documented reverse-proxy requirement.
- **Open:** extra servers' metrics need a manual Prometheus target.
- **Open:** the agent uses `pid: host` and mounts `/var/log`; container actions
  need the Docker socket (root-equivalent, off by default).
- **Open:** the in-process rate limiter is not shared across instances.
- **Linux only:** the agent reads `/proc`; on Docker Desktop it measures the VM.
- **Open:** no published images; users must build locally.

## 6. Incomplete or unverified features

Listed in `docs/ARCHITECTURE.md` §9. In short: per-container metrics and logs
are not collected; the planner is keyword-based; no structured incident
timeline view; dashboard thresholds are not configurable; the `tool_calls`
table and `api_keys` are reserved but unused; the Kubernetes agent is not
exercised in CI; closed-loop verification is host-level and is tested with
simulated telemetry plus a live snapshot check, not yet against a real
remediation.

## 7. Documentation gaps

**Fixed:** root README, self-hosting, configuration, security model, demo,
contributing, code of conduct, security policy, changelog, issue/PR templates,
CI workflow, and the stale "MVP/phase" and Grafana wording.
**Open:** `CODE_OF_CONDUCT.md` and `SECURITY.md` contain a
`[MAINTAINER CONTACT]` placeholder that only you can fill in; the frontend has no
README of its own beyond what the root provides.

## 8. Required actions before going public

1. Decide C1: make the repo private until the rest is done, or accept the
   current exposure.
2. Commit `LICENSE` and `NOTICE` (done in the working tree; check the copyright line).
3. Decide on the history/email question (section 3).
4. Fill the two contact placeholders; enable GitHub private vulnerability
   reporting on the repo.
5. Run `gitleaks detect` (or `trufflehog git file://.`) over full history.
6. Rotate the Anthropic key if it was ever shared.
7. Decide on a signup switch (C6) and Loki ingest authentication (C4), or ship
   with them documented as known gaps.
8. Commit the working tree, confirm CI is green, tag `v0.1.0`, publish
   (all yours: nothing here was pushed or tagged).
