# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/). The project is pre-1.0
and has no tagged release yet.

## [Unreleased]

### Added
- Apache-2.0 `LICENSE` and `NOTICE`.
- Evidence-driven investigations: numbered evidence items, scored hypotheses,
  citation validation, and an explicit "Not measured" list.
- Closed-loop verification: before/after CPU, memory and disk snapshots around
  every approved action, with a stored verdict and a linked incident moved to
  `mitigated` on verified recovery.
- Credential rotation and revocation, with connect-time re-checks.
- Tenant-scoped PromQL/LogQL (Node proxy and Python engine).
- Prompt-injection envelope for logs and tool output.
- Per-action timeout and output cap in the remote agent.
- `scripts/setup-env.sh`, `scripts/demo.sh`, CI workflow, issue/PR templates.
- Documentation: self-hosting, configuration, security model, demo.

### Changed
- Product name is now **ai-sre** (branding and docs only; package and image
  names are unchanged).
- Compose binds every published port to `127.0.0.1` by default, requires the
  four secrets, and pins `redis:7.2-alpine`, Prometheus, Loki and Grafana.
- The backend refuses weak or reused secrets in production.
- Grafana is opt-in (`npm run grafana`).
- Root `README.md` rewritten; the former README is now `docs/ARCHITECTURE.md`.

### Fixed
- Cross-organization proposals and tool dispatch are rejected; execution
  re-checks server ownership.
- Memory and disk queries are scoped to the server being investigated.
