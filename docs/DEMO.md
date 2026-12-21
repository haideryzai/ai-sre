# Demo

A reproducible demo of the parts that work today, with their limits stated up
front.

## What can be demonstrated honestly

Two scenarios whose effect is visible in the host telemetry ai-sre collects.
Both were verified against a running stack (values are the Docker VM's):

| Scenario | Command | Measured |
|---|---|---|
| CPU saturation | `scripts/demo.sh cpu-start` | 1.8% → 100% → 1.5% after stop |
| Memory pressure | `scripts/demo.sh mem-start` | 16.9% → 74.6% → 15.0% after stop |

`scripts/demo.sh reset` stops everything the script started. It only ever
touches containers named `aiops-demo-*`.

## 3–5 minute walkthrough

1. `./scripts/setup-env.sh && docker compose up -d --build`, open
   <http://localhost:5173>, register. Set a real LLM provider for the best result.
2. **Baseline (30 s).** Ask "how is this server doing?" Show the evidence rows:
   each has an id, the exact query, and a normal/elevated signal.
3. **Inject (45 s).** `scripts/demo.sh cpu-start`, wait ~45 s.
4. **Diagnose (90 s).** Ask "why is CPU high on this server?" Point at:
   evidence items marked *elevated*; hypotheses with confidence chips; the
   **Not measured** list; and that a hypothesis with no supporting evidence shows
   as *unsupported* rather than being asserted.
5. **Remediate (60 s).** If a mutating action is proposed, show the Approvals
   page: rationale, target, confidence. Nothing has run. Approve or reject.
   After about 45 s the execution history shows the verification verdict from
   fresh telemetry.
6. `scripts/demo.sh reset`.

## Limits to say out loud

- The agent measures the Docker VM on Docker Desktop (Mac/Windows). The demo is
  about the *method*, not your laptop's OS.
- A CPU-burning container is visible as host CPU, but ai-sre has **no
  per-container metrics**, so it can say CPU is saturated, not *which container*
  is responsible, unless a process-level tool surfaces it.
- The remediation step needs an action that fits. `restart_container` requires
  the Docker socket mount (commented out by default); without it the proposal is
  refused by the agent and the verdict is `not_run`. That is the safe default.
- Nginx failures, crash loops and full-disk scenarios are **not** supported by
  this demo: they need container metrics/logs that are not collected yet.
- The `mock` provider produces canned reasoning. The evidence is real; the
  prose is not.
