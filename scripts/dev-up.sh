#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
COMPOSE_FILE="docker-compose.dev.yml"
PROJECT="ruangkit-dev"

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

if ! docker volume inspect ruangkit_dev_pg_data >/dev/null 2>&1; then
  docker volume create ruangkit_dev_pg_data >/dev/null
fi

# Stop legacy standalone dev postgres container (preserving ruangkit_dev_pg_data) if present
if docker ps -a --format '{{.Names}}' | grep -qx 'ruangkit-dev-postgres'; then
  echo "Migrating legacy ruangkit-dev-postgres container to $PROJECT Compose stack (volume preserved)..."
  docker stop ruangkit-dev-postgres >/dev/null 2>&1 || true
  docker rm ruangkit-dev-postgres >/dev/null 2>&1 || true
fi

docker compose -f "$COMPOSE_FILE" -p "$PROJECT" up -d --build

echo "Waiting for RuangKit dev stack readiness and Cloudflare Quick Tunnel URL..."
DEADLINE=$(( $(date +%s) + 120 ))
TUNNEL_URL=""
while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  APP_READY=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps --format json app 2>/dev/null | grep -o '"Health":"healthy"' || true)
  if [ -n "$APP_READY" ]; then
    RAW_JSON=$(docker compose -f "$COMPOSE_FILE" -p "$PROJECT" exec -T app cat /runtime/tunnel-state.json 2>/dev/null || true)
    if [ -n "$RAW_JSON" ]; then
      TUNNEL_URL=$(printf '%s' "$RAW_JSON" | node -e '
        const fs = require("fs");
        try {
          const data = JSON.parse(fs.readFileSync(0, "utf8"));
          if (/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(data.origin || "")) {
            process.stdout.write(data.origin);
          }
        } catch {}
      ')
      if [ -n "$TUNNEL_URL" ]; then
        break
      fi
    fi
  fi
  sleep 2
done

if [ -z "$TUNNEL_URL" ]; then
  echo "Error: Timed out waiting for app readiness or Cloudflare Quick Tunnel URL." >&2
  docker compose -f "$COMPOSE_FILE" -p "$PROJECT" ps
  exit 1
fi

echo "RuangKit Docker dev stack is ready."
echo "Preview URL: $TUNNEL_URL"
