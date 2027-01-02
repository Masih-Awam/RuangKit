#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
SERVICE="${1:-app}"
docker compose -f docker-compose.dev.yml -p ruangkit-dev restart "$SERVICE"
"$ROOT_DIR/scripts/dev-status.sh"
