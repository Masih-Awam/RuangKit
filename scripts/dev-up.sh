#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
COMPOSE_FILE="docker-compose.dev.yml"
PROJECT="ruangkit-dev"
BUILD_FLAG=""
if [ "${1:-}" = "--build" ]; then
  BUILD_FLAG="--build"
fi

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not reachable." >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "Error: .env file is missing in $ROOT_DIR." >&2
  exit 1
fi

if ! grep -q '^POSTGRES_PASSWORD=' .env || [ -z "$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)" ]; then
  echo "Error: POSTGRES_PASSWORD must be set in .env." >&2
  exit 1
fi

if ! grep -q '^RUANGKIT_SECRET_KEY=' .env || [ -z "$(grep '^RUANGKIT_SECRET_KEY=' .env | cut -d= -f2-)" ]; then
  echo "Error: RUANGKIT_SECRET_KEY must be set in .env." >&2
  exit 1
fi

if docker ps --format '{{.Names}}' | grep -qx 'ruangkit-dev-postgres'; then
  echo "Error: Legacy standalone container 'ruangkit-dev-postgres' is still running. Stop it manually before starting $PROJECT." >&2
  exit 1
fi

if ! docker volume inspect ruangkit_dev_runtime_pg_data >/dev/null 2>&1; then
  docker volume create ruangkit_dev_runtime_pg_data >/dev/null
fi

if [ -n "$BUILD_FLAG" ]; then
  docker compose -f "$COMPOSE_FILE" -p "$PROJECT" up -d --build
else
  docker compose -f "$COMPOSE_FILE" -p "$PROJECT" up -d
fi

echo "Waiting for RuangKit dev stack readiness and synchronized Cloudflare Quick Tunnel URL..."
DEADLINE=$(( $(date +%s) + 120 ))
TUNNEL_URL=""
while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  APP_READY=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps --format json app 2>/dev/null | grep -o '"Health":"healthy"' || true)
  if [ -n "$APP_READY" ]; then
    SYNC_CHECK=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" exec -T app node -e '
      const fs = require("node:fs");
      import("./scripts/lib/dev-tunnel-url.mjs").then(async ({ parseSynchronizedTunnelState, parseTryCloudflareHostname }) => {
        try {
          const state = parseSynchronizedTunnelState(fs.readFileSync("/runtime/tunnel-state.json", "utf8"));
          if (!state) return;
          const res = await fetch(process.env.DEV_TUNNEL_METRICS_URL || "http://cloudflared:2000/quicktunnel", {
            signal: AbortSignal.timeout(2000),
          });
          if (!res.ok) return;
          const live = parseTryCloudflareHostname((await res.json())?.hostname);
          if (live && live.origin === state.origin) {
            process.stdout.write(state.origin);
          }
        } catch {}
      });
    ' 2>/dev/null || true)
    if [ -n "$SYNC_CHECK" ]; then
      TUNNEL_URL="$SYNC_CHECK"
      break
    fi
  fi
  sleep 2
done

if [ -z "$TUNNEL_URL" ]; then
  echo "Error: Timed out waiting for app readiness or synchronized Cloudflare Quick Tunnel URL." >&2
  docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps
  exit 1
fi

echo "RuangKit Docker dev stack is ready."
echo "Preview URL: $TUNNEL_URL"
