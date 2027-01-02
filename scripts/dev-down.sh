#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
# Stops and removes project containers and networks only; preserves persistent DB volume.
docker compose -f docker-compose.dev.yml -p ruangkit-dev down
