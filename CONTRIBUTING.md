# Contributing

Thanks for helping. This project executes changes on real servers, so the bar
for anything touching execution, scoping or credentials is deliberately high.

## Ground rules

1. **Nothing mutates without proposal → policy → approval.** Do not add a path
   that skips any of the three. See [ARCHITECTURE.md §7.4](docs/ARCHITECTURE.md).
2. **Evidence is written by code.** The model may cite it, never create it.
3. **Don't claim what isn't tested.** If a capability is partial, the status
   section in `docs/ARCHITECTURE.md` says so. Keep it true.
4. **Authorization changes need a denial test**: show the wrong org/role/replay
   is refused, not only that the right one works.
5. **No secrets, hostnames or personal data** in code, fixtures or issues.

## Setup

```bash
npm install
npm run infra:up
npm -w backend run dev          # backend
npm -w frontend run dev         # frontend
```

## Tests

| Area | Command |
|---|---|
| Backend unit | `npm -w backend test` |
| Backend integration (needs Docker) | `npm -w backend run test:integration` |
| Typecheck | `npm -w backend run typecheck` |
| Frontend build | `npm -w frontend run build` |
| Agent engine | `cd agent-engine && pip install -r requirements.txt -r requirements-dev.txt && pytest` |
| Remote agent | `docker run --rm -v "$PWD/remote-agent":/src -w /src golang:1.24 go test ./...` |

Run the Go tests on Linux: they read `/proc`.

`backend/src/metrics/scope.ts` and `agent-engine/app/tools/scope.py` implement the
same tenant scoper. Change them together.

## Pull requests

Keep them focused, fill in the template, and explain how you tested behaviour.
Update docs in the same PR. CI must pass.

## Licensing

The project is licensed under [Apache-2.0](LICENSE). Unless you state
otherwise, a contribution you submit is licensed under the same terms
(Apache-2.0 section 5). Do not submit code you do not have the right to license
this way.
