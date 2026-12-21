#!/usr/bin/env bash
# Create or complete .env with strong random secrets.
#   ./scripts/setup-env.sh
# Idempotent and non-destructive: existing values are never overwritten, except
# secrets that are empty or still a shipped placeholder. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { cp .env.example .env; echo "created .env from .env.example"; }
chmod 600 .env

# 48 random alphanumeric characters. Not a bare `tr | head` pipeline: head closing
# the pipe sends SIGPIPE to tr, which pipefail turns into a silent script abort.
gen() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    python3 -c 'import secrets; print(secrets.token_hex(24))'
  fi
}

for key in JWT_ACCESS_SECRET JWT_REFRESH_SECRET JWT_AGENT_SECRET INTERNAL_API_SECRET; do
  current="$(grep -E "^${key}=" .env | head -1 | cut -d= -f2- || true)"
  if [ -z "$current" ] || echo "$current" | grep -qiE 'change-?me|^dev-'; then
    value="$(gen)"
    if grep -qE "^${key}=" .env; then
      # portable in-place edit (BSD and GNU sed)
      sed -i.bak -E "s|^${key}=.*|${key}=${value}|" .env && rm -f .env.bak
    else
      printf '%s=%s\n' "$key" "$value" >> .env
    fi
    echo "generated ${key}"
  fi
done

echo
echo ".env is ready. Next:"
echo "  - set LLM_PROVIDER=anthropic and ANTHROPIC_API_KEY (or openai) for real reasoning; 'mock' is canned"
echo "  - docker compose up -d --build"
