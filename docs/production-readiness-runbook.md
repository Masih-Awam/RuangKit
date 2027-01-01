# RuangKit Production Readiness & Artifact-Only Operations Runbook

> Hardened baseline through `#32`–`#37`. Local E2E and production deployments **must use published artifacts only** (GHCR container images and official GitHub Release assets) — never source checkouts, `npm run build`, or local development servers.
> **Publication Status (Unpublished Candidate):** As of this commit, `gh release list` reports **no releases found**, and GHCR package enumeration could not be verified from the cloud integration token (`403 Resource not accessible by integration`). No candidate image or release has been published yet; owner approval is required to dispatch `.github/workflows/release-server.yml` and `.github/workflows/release-core.yml`.

## 1. Artifact Inventory & Compatibility

| Artifact | Source / Workflow | Registry / Asset Placeholder (Unpublished) | Notes |
| --- | --- | --- | --- |
| Cloud Backend + Compiled Web UI | `Dockerfile` via `.github/workflows/release-server.yml` (`workflow_dispatch`) | `ghcr.io/farismnrr/ruangkit-server:<version_tag>` (`@sha256:<digest>`) | Non-root `node` (`node:26-alpine`), `apk upgrade`, `postgresql17-client`, compiled `apps/web/dist` + `apps/server/dist` + `packages/contracts/dist`, `npm prune --omit=dev`, includes `scripts/pg-backup.mjs` & `scripts/migrate-sqlite-to-pg.mjs`. |
| RuangKitCore + Sidecars (`core` profile) | `ruangkit-core/Dockerfile` (`runtime`, `mosquitto`, `zigbee2mqtt`) via `.github/workflows/release-server.yml` | `ghcr.io/farismnrr/ruangkit-{core,mosquitto,zigbee2mqtt}:<version_tag>` | Static musl Rust binary (`65532:65532`, `/app/ruangkit-core healthcheck`) + patched Mosquitto 2.1.4 + Zigbee2MQTT 2.14.4 (`ws@8.23.4`). |
| RuangKitCore Native Binaries | `.github/workflows/release-core.yml` (`workflow_dispatch`) | GitHub Release `<version_tag>` + `.sha256` + Ed25519 signature | Signed with `CORE_SIGNING_KEY` secret. |
| PostgreSQL + TimescaleDB | Upstream pinned image | `timescale/timescaledb:2.18.2-pg17` | Private bridge network only (`docker-compose.prod.yml`). |
| Artifact Compose | `docker-compose.prod.yml` | Included in release / ops bundle | Image-only (`no build:`), `read_only: true`, `no-new-privileges:true`. |

## 2. Authentication & Authorization Matrix

| Surface | Access Level | Notes |
| --- | --- | --- |
| `GET /.well-known/jwks.json`, `GET /api/auth/jwks.json` | Public | `Cache-Control: no-cache, no-store, must-revalidate` |
| `POST /api/auth/register`, `login`, `refresh`, `logout` | Public + Same-Origin CSRF | `isSameOriginRequest` checks `Sec-Fetch-Site` + `Origin`/`Referer` against `PUBLIC_BASE_URL` / `ALLOWED_ORIGINS`; `ALLOW_PUBLIC_REGISTRATION=false` disables public signup (`403`). |
| `GET /api/health`, `GET /api/ready` | Public | `/api/health` = liveness (`200`); `/api/ready` = coalesced DB + signing + `!shuttingDown` (`200`/`503`). |
| `GET /api/installer/core/*` | Public (20/60s/IP) | Path-traversal guarded (`realpathSync` inside `distDir`). |
| `GET /api/auth/me`, `GET /api/v1/history/*`, `PUT /api/v1/history/selection` | Authenticated (`Member` or `Administrator`) | Owner-scoped by verified DB user ID. |
| `GET/POST/PATCH/DELETE /api/cores/:coreId/tuya/ir/(remotes\|codes\|learn\|operations\|commands)/*` | Authenticated + Core Owner | Foreign `coreId` denied (`404`) even for another `Administrator`. |
| `GET /api/admin/traces/:traceId`, `GET /api/cores/:coreId/db`, `POST /api/cores/:coreId/console`, `POST /api/cores/:coreId/tuya/ir/(export\|import*)`, `GET/POST /api/cores/:coreId/tuya/cloud/*` | `Administrator` + Core Owner | Verified against DB role (`userRepo.findById`), not JWT claim alone. |
| WS `adminOnlyActions` (`core:*`, `cloud-mqtt:*`, `mqtt:publish`, `tuya:*`, `zigbee:permit-join`, `device:toggle`, `device:level`, `scene:run`, `automation:test`) | `Administrator` + Core Owner | Idle/revoked/role-changed WS sockets closed (`1008`) on expiry/revalidation; queued frames abort on close. |

## 3. Resource Bounds & Defaults

| Component | Limit / Default | Behavior on Limit |
| --- | --- | --- |
| Auth `login`/`register` rate limit | 10 req / 60s per IP & email; Map cap 4096 | `429` + `Retry-After: 60` |
| Auth `refresh` / `logout` rate limit | `refresh`: 20/60s/IP; `logout`: 60/60s/IP | `429` + `Retry-After: 60` |
| `scrypt` (`N=2^17`, 256 MiB maxmem) | 2 active, 16 pending | `503 auth-overloaded` + `Retry-After: 2` |
| Express JSON body | 512 KiB; max depth 24; no `__proto__`/`constructor`/`prototype` | `413` / `400` |
| WebSocket gateway | 200 clients, 10/IP, 64 KiB payload, 5s auth timeout, 60 frames/10s, 32 pending frames, 1 MiB buffer | `429` upgrade or `1008`/`1013` close |
| Per-owner workspace queue | Depth 100 | `429 workspace-busy` |
| History accumulators / Trace writes | 5000 accumulators; 32 pending `trace_errors` writes | Rate-limited overflow warn / drop DB write (ring+stderr kept) |
| PostgreSQL pool | `PG_POOL_MAX=10`, `idle=30s`, `connect=5s`, `statement=10s` | Timeout error |
| Graceful shutdown | Single 4000ms absolute deadline (1500ms flush cap) | Exits `0` on clean drain, `1` on timeout/error |

## 4. Artifact-Only Deployment, Backup & Rollback

1. **Publish Candidate (Owner Approval Required):**
   - Dispatch `.github/workflows/release-server.yml` (`ref: dev`, `version_tag: vX.Y.Z-rc.1`, `publish_ghcr: true`) and `.github/workflows/release-core.yml` if native Core binaries are needed. Record the output image digests.
2. **Pull & Configure (No Source Checkout):**
   - Extract the release ops bundle (`ruangkit-ops-<version_tag>.tar.gz` after verifying `sha256sum -c ruangkit-ops-<version_tag>.tar.gz.sha256`) and create `.env` with:
     - `RUANGKIT_SERVER_IMAGE=ghcr.io/farismnrr/ruangkit-server@sha256:<digest>` (and `RUANGKIT_CORE_IMAGE`, `RUANGKIT_MOSQUITTO_IMAGE`, `RUANGKIT_ZIGBEE2MQTT_IMAGE` if using `--profile core`)
     - `POSTGRES_PASSWORD=<openssl rand -hex 24>` (URL-safe hex/alphanumeric; avoid `@`, `:`, `/`, `?`, `#`)
     - `RUANGKIT_SECRET_KEY=<openssl rand -base64 32>` (back up separately!)
     - `PUBLIC_BASE_URL=https://ruangkit.local.test` (production enforces HTTPS `PUBLIC_BASE_URL`; for local E2E, terminate TLS via a reverse proxy forwarding to `server:3000` or `127.0.0.1:3000` with `TRUSTED_PROXY=172.16.0.0/12,127.0.0.1` so `Secure; HttpOnly; SameSite=Lax` refresh cookies work without weakening production checks)
     - `PG_SSL_MODE=disable` (only on the private `ruangkit_internal` compose network; for external PG set `PG_SSL_MODE=verify-full` + `PG_SSL_CA_PATH`, and never put `ssl*` parameters in `DATABASE_URL`).
3. **Start & Verify:**
   - `docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d` (add `--profile core` for Core + Mosquitto + Zigbee2MQTT)
   - Verify `curl -fsS http://127.0.0.1:3000/api/ready` returns `{"status":"ready",...}`.
4. **Backup & Staged Restore (Persistent `./backups:/backups` Mount):**
   - Backup (while running or stopped):
     `docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint node server scripts/pg-backup.mjs backup --database-url "$DATABASE_URL" --out-dir /backups`
   - Staged Restore (stop `server` before mutating live DB):
     `docker compose -f docker-compose.prod.yml stop server`
     `docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint node server scripts/pg-backup.mjs restore --dump /backups/<file>.dump --staged-url "$STAGED_DATABASE_URL" --live-url "$DATABASE_URL"`
     `docker compose -f docker-compose.prod.yml up -d server`
5. **Rollback:**
   - Run `docker compose -f docker-compose.prod.yml stop server`, restore the pre-upgrade `.dump` into a clean DB using the `run --rm ... pg-backup.mjs restore` command above, pin `RUANGKIT_SERVER_IMAGE` back to the prior `@sha256:<digest>`, and run `docker compose -f docker-compose.prod.yml up -d server`.

## 5. Incident Troubleshooting

- **DB Down**: `/api/ready` returns `503` (`database: unavailable`). Restore PG; `/api/ready` recovers to `200`.
- **Core / Cloud Broker Offline**: `/api/ready` stays `200`; Workspace/Hardware UI reports `disconnected`/`error`.
- **Revoked Session / Replay**: Replay revokes only that refresh family + its access sessions and closes its WS sockets (`1008`). Re-login via `/api/auth/login`.
- **Failed Migration**: Startup closes pool/listeners and exits `1`. Restore backup before retrying.
- **Partial-Hour Crash Loss**: Only completed UTC hours flush (`flushCompletedHours`); in-progress hour buckets are not fabricated.

## 6. Owner Real-Device E2E Handoff Checklist

Execute against published candidate artifacts and disposable data (never commit real secrets):

1. **Core Transports (Direct / Cloud-MQTT / Hybrid)**: WS `core:add` / `core:configure` → `core:sync`. Expect `command:ok`, `core_nodes` status `connected`/`linked`, `GET /api/ready` = `200`.
2. **MQTT MCU Numeric Pin**: Publish numeric JSON on MCU topic; expect `telemetry:delta` with updated pin value. Send WS `mcu:pin:set`; expect `command:ok` and reported state update.
3. **Zigbee**: WS `zigbee:permit-join` (`60s`), pair multi-endpoint device, send WS `device:toggle` per endpoint; expect `command:ok` and reported state.
4. **Tuya Local (LAN)**: WS `tuya:local:discover` → `tuya:local:connect` (deviceId, localKey, LAN IPv4). Send WS `device:toggle`; expect `tuya_local` delta. Disconnect LAN and verify error without Cloud fallback.
5. **Tuya Cloud (Manual)**: WS `tuya:cloud:configure` → `tuya:cloud:sync` → `tuya:cloud:refresh` (mind daily API quota). Expect updated device snapshot.
6. **IR Learn / Send / Import / Export**: `POST /api/cores/:coreId/tuya/ir/learn`, `POST /api/cores/:coreId/tuya/ir/codes/:codeId/send`, `POST /api/cores/:coreId/tuya/ir/export`, `POST /api/cores/:coreId/tuya/ir/import/preview` → `import`. Expect `200`/`201` and saved/sent code ack.
7. **Scenes & Automations**: WS `scene:add` + `automation:add` → `scene:run` + `automation:test`. Expect `command:ok` and durable slot execution.
8. **Dashboard Selected Hourly History**: `PUT /api/v1/history/selection` with numeric device/pin sources; observe samples across a UTC hour boundary; query `GET /api/v1/history/energy` and `/api/v1/history/sensor`. Expect only selected sources.
9. **Reboot / Reconnect / Unknown Command / Backup & Restore**: Restart `server` + `core`; send unknown WS action (expect `400` problem, no crash); run `pg-backup.mjs backup` and `pg-backup.mjs restore --dump ... --staged-url ... --live-url ...` on disposable DB and verify readback.
