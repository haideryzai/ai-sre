#!/usr/bin/env bash
# Runs the integration tests against a throwaway Postgres container that this
# script starts and removes. Requires a running Docker daemon.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="aiops-it-$$"
PORT="${IT_PG_PORT:-55432}"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$NAME" -e POSTGRES_USER=aiops -e POSTGRES_PASSWORD=aiops -e POSTGRES_DB=aiops \
  -p "127.0.0.1:$PORT:5432" postgres:16 >/dev/null
for _ in $(seq 1 30); do docker exec "$NAME" pg_isready -U aiops >/dev/null 2>&1 && break; sleep 1; done
export TEST_DATABASE_URL="postgres://aiops:aiops@127.0.0.1:$PORT/aiops"
DATABASE_URL="$TEST_DATABASE_URL" JWT_ACCESS_SECRET=test-access-secret JWT_REFRESH_SECRET=test-refresh-secret \
  JWT_AGENT_SECRET=test-agent-secret INTERNAL_API_SECRET=test-internal-secret LOG_LEVEL=silent \
  npx tsx src/db/migrate.ts up
npx vitest run "$@"
