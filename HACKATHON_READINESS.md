# Hackathon readiness

Only things that exist and were checked are listed as done. Anything else is
under "Not done" or "Limits".

## The problem and the difference

On-call engineers ask "what's wrong with this server?" and get either raw
dashboards or a confident-sounding LLM answer with no way to check it. ai-sre
makes the answer **auditable**: every claim cites a numbered observation written
by code (with its query and time range), hypotheses are scored against that
evidence, the answer lists what was *not* measured, no fix runs without a stored
proposal + policy check + human approval, and afterwards telemetry is re-measured
to say whether the fix worked.

## Done and verified

| Capability | How it was verified |
|---|---|
| Numbered evidence, hypothesis scoring, citation validation, "Not measured" | 49 Python tests; live run on a real question (disk) produced an *unsupported* verdict for a hypothesis the evidence did not back |
| Execution guarantee (proposal → policy → approval → execution-time re-check) | 28 backend integration tests, including denials (cross-org, wrong role, replay, failed agent, dispatch error) |
| Tenant-scoped PromQL/LogQL | 18 scoper tests (TS) plus the Python port's tests |
| Credential rotate/revoke, connect-time re-check | integration tests, including old-secret-stops-working |
| Closed-loop verification | 11 verdict unit tests; 9 integration tests (recovered, unchanged, unavailable, failed action, dispatch error, telemetry down, idempotent, tenant-scoped, resume after restart); the live snapshot function was run against the running Prometheus |
| Startup guard against weak secrets | 3 unit tests; negative and escape-hatch runs against the built image |
| Go agent: allowlist, timeout, output cap | `go test` + `go vet` on Linux |
| Compose hardening: loopback ports, required secrets, pinned images | `docker compose config`, port listing of the running stack, CI check for the no-secrets failure |
| Reproducible load scenarios | `scripts/demo.sh`: CPU 1.8→100→1.5 %, memory 16.9→74.6→15.0 % in Prometheus |

Latest results: backend 60/60 (32 unit + 28 integration), agent engine 49/49,
Go packages with tests all `ok`, frontend production build succeeds, stack
healthy with the current images.

## Demo

[docs/DEMO.md](docs/DEMO.md): a 3–5 minute script using the two verified
scenarios. Set a real LLM provider first; `mock` produces canned prose.

## Not done / limits to state plainly

- **Verification is host-level** (CPU, memory, disk). It cannot confirm a
  specific container or endpoint recovered. It has not been run against a real
  successful remediation, only simulated telemetry and a live snapshot read.
- **No container metrics or logs**, so crash-loop, nginx-502 and disk-fill
  scenarios cannot be diagnosed from telemetry. They are not in the demo.
- **Linux only.** On Docker Desktop the agent measures the VM.
- The planner is keyword-based; the model does not choose tools.
- No structured incident-timeline view; dashboard thresholds fixed.
- Container remediation needs the Docker socket, which is not mounted by default.
- No UI for credential rotate/revoke (API only).
- The repository is already public and the git history carries a personal
  email; see [PUBLIC_RELEASE_AUDIT.md](PUBLIC_RELEASE_AUDIT.md).

## Submission checklist

- [x] License chosen: Apache-2.0 (uncommitted)
- [ ] Fill the contact placeholders (`SECURITY.md`, `CODE_OF_CONDUCT.md`)
- [ ] Commit the working tree; confirm CI is green on GitHub (CI has not run yet)
- [ ] Record the demo run with a real LLM provider
- [ ] Decide repository visibility and history clean-up (audit §1, §3)
