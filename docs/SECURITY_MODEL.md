# Security model

What ai-sre enforces, what it only mitigates, and what is still open. See
[SECURITY.md](../SECURITY.md) to report a vulnerability.

## Trust boundaries

```
browser ──JWT──▶ backend ◀──shared secret── agent-engine ──▶ LLM provider
                   │  ▲
        outbound WS│  │ enrollment / agent JWT
                   ▼  │
              remote agents (per server)
```

The **backend is the only authority.** The agent engine and the model can
suggest; they cannot execute, and they cannot name another tenant's server.

## Enforced (and tested)

- **No mutation without approval.** A stored proposal, a passing role policy and
  an approval record are required; the check is repeated at execution time
  ([ARCHITECTURE.md §7.4](ARCHITECTURE.md)). Proposals are validated against the
  action allowlist and must target a server in the caller's organization.
- **Tenant isolation.** Every PromQL/LogQL query is rewritten to carry the
  server's id on every selector; queries that name `server_id`, `org_id` or
  `__name__` are rejected. The engine's tool dispatch re-verifies server
  ownership.
- **Allowlist-only agent.** No shell handler exists. Each action has a 90 s
  timeout and a 1 MiB output cap.
- **Credential lifecycle.** One-time enrollment tokens; rotate and revoke; a
  revoked credential is refused on reconnect and the live socket is closed.
- **Audit log** of proposals, approvals, executions, verdicts and credential
  changes.
- **Startup guard** against weak or reused secrets in production.

## Mitigated, not solved

- **Prompt injection.** Logs and tool output are wrapped in a randomised
  `<untrusted-data>` envelope with a system notice, and the model's output is
  re-validated by code (citations, proposals). A sufficiently adversarial log
  line can still bias prose. Treat the explanation as advice; the *actions* are
  gated by code and a human.
- **Hypothesis confidence** is a heuristic, not a probability.

## Known gaps

- **Unauthenticated Loki ingest.** Anyone who can reach Loki can push log lines
  claiming any `server_id`, which can poison evidence. Keep it on loopback or
  behind a firewall/VPN.
- **No browser TLS.** Terminate TLS in a reverse proxy.
- **CORS is open unless `CORS_ORIGINS` is set.**
- **Docker socket.** Mounting it into the agent (needed for container actions)
  is root-equivalent on the host. It is off by default. The agent also runs with
  `pid: host` and mounts `/var/log` to read host processes and logs.
- **In-process rate limiting**, not shared across backend instances.
- **Extra servers' metrics** need a manual Prometheus target and are
  unauthenticated at the scrape endpoint.
- **Open registration.** Anyone who can reach the backend can register and
  create their own organization (tenants stay isolated from each other, but a
  public instance will accumulate strangers' accounts). There is no signup
  restriction, email verification, or invite email flow. Keep the instance
  private until a signup switch exists.
- Dependencies are not yet scanned in CI.
