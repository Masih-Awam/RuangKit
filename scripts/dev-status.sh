#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
COMPOSE_FILE="docker-compose.dev.yml"
PROJECT="ruangkit-dev"

docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps

RAW_JSON=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" exec -T app cat /runtime/tunnel-state.json 2>/dev/null || true)
if [ -z "$RAW_JSON" ]; then
  echo "Tunnel URL: unavailable (tunnel-state.json not found)" >&2
  exit 1
fi

TUNNEL_URL=$(printf '%s' "$RAW_JSON" | node -e '
  const fs = require("fs");
  try {
    const data = JSON.parse(fs.readFileSync(0, "utf8"));
    if (/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(data.origin || "")) {
      process.stdout.write(data.origin);
    }
  } catch {}
')

if [ -z "$TUNNEL_URL" ]; then
  echo "Tunnel URL: invalid or missing" >&2
  exit 1
fi

echo "Preview URL: $TUNNEL_URL"
