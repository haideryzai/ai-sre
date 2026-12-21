# Security policy

ai-sre can run commands on servers, so security reports matter.

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub's
[private vulnerability reporting](../../security/advisories/new) for this
repository, or contact **[MAINTAINER CONTACT: to be filled in before release]**.

Please include what you found, the version/commit, and steps to reproduce. We
aim to acknowledge within a few days. This is a small project without a bug
bounty or a formal SLA.

## Scope

In scope: authorization bypass (cross-tenant access, executing without
approval), query-scoping escapes, credential handling, agent allowlist
escapes, prompt-injection paths that lead to an *action*.

Known and documented gaps (unauthenticated Loki ingest, open CORS by default,
open registration, Docker socket exposure) are listed in
[docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md); reports that restate them
are welcome as suggestions, not vulnerabilities.

## Supported versions

Pre-1.0: only the latest commit on `master` is supported.
