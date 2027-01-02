#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
COMPOSE_FILE="docker-compose.dev.yml"
PROJECT="ruangkit-dev"

docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps

APP_READY=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps --format json app 2>/dev/null | grep -o '"Health":"healthy"' || true)
if [ -z "$APP_READY" ]; then
  echo "App status: not healthy" >&2
  exit 1
fi

RAW_JSON=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" exec -T app cat /runtime/tunnel-state.json 2>/dev/null || true)
if [ -z "$RAW_JSON" ]; then
  echo "Tunnel URL: unavailable (tunnel-state.json not found)" >&2
  exit 1
fi

TUNNEL_URL=$(printf '%s' "$RAW_JSON" | node -e '
  const fs = require("fs");
  import("./scripts/lib/dev-tunnel-url.mjs").then(({ parseSynchronizedTunnelState }) => {
    const parsed = parseSynchronizedTunnelState(fs.readFileSync(0, "utf8"));
    if (parsed) process.stdout.write(parsed.origin);
  });
')

if [ -z "$TUNNEL_URL" ]; then
  echo "Tunnel URL: stale, unsynchronized, or invalid" >&2
  exit 1
fi

echo "Preview URL: $TUNNEL_URL"
