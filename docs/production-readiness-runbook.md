# RuangKit Production Readiness & Artifact-Only Operations Runbook

> Hardened baseline through `#32`–`#37`. Local E2E and production deployments **must use published artifacts only** (GHCR container images and official GitHub Release assets) — never source checkouts, `npm run build`, or local development servers.
> **Publication Status (Unpublished Candidate):** As of this commit, `gh release list` reports **no releases found**, and GHCR package enumeration could not be verified from the cloud integration token (`403 Resource not accessible by integration`). No candidate image or release has been published yet; owner approval is required to dispatch `.github/workflows/release-server.yml` and `.github/workflows/release-core.yml`.

## 1. Artifact Inventory & Compatibility

| Artifact | Source / Workflow | Registry / Asset Placeholder (Unpublished) | Notes |
| --- | --- | --- | --- |
| Cloud App (`ruangkit-server`) | `Dockerfile` via `.github/workflows/release-server.yml` (`workflow_dispatch`) | `ghcr.io/farismnrr/ruangkit-server:<app_version>` (`@sha256:<digest>`) | Independent App lifecycle. Non-root `node` (`uid 1000`), `apk upgrade`, `postgresql17-client`, compiled JS/web, `npm prune --omit=dev`. |
| RuangKitCore Native Binaries | `.github/workflows/release-core.yml` (`workflow_dispatch`) | GitHub Release `<core_version>` + `.sha256` + Ed25519 signature | Independent Core lifecycle (`x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`, Windows/macOS). Signed with `CORE_SIGNING_KEY`. **Immutable release policy:** never re-run `release-core.yml` against an already-published tag (`gh release upload --clobber` must not overwrite released assets). |
| RuangKitCore Container (Optional) | `ruangkit-core/Dockerfile` (`runtime`, `mosquitto`, `zigbee2mqtt`) | `ruangkit-core/docker-compose.yml` / `docker-compose.usb.yml` | Independent from App compose; not required for Cloud App + local native Core E2E. |
| PostgreSQL + TimescaleDB | Upstream pinned image | `timescale/timescaledb:2.18.2-pg17` | Private bridge network only (`docker-compose.prod.yml`). |

## 2. Cloud App + Local Native Core E2E Topology & Auth Direction

- **Supported Cross-NAT Topology (`cloud-mqtt` — recommended for local native Core behind NAT):**
  - Cloud App (`ruangkit-server` + `postgres` in cloud) and local native `ruangkit-core` both connect **outbound** over TLS (`mqtts://` or `wss://`) to a shared TLS MQTT broker (`CLOUD_MQTT_URL`, `CLOUD_MQTT_USER`, `CLOUD_MQTT_PASS`).
  - Local Core identifies itself with `CLOUD_MQTT_CORE_KEY` (`3–48` chars `[a-zA-Z0-9_-]`) and verifies/signs downlinks on `ruangkit/v1/cores/<coreKey>/cmd` using shared HMAC-SHA256 key `CLOUD_MQTT_COMMAND_KEY` (`>= 32` bytes). No inbound port forwarding to the owner's LAN is required.
- **Direct HTTP Mode (`http` / `hybrid`):**
  - `CORE_AUTH_TOKEN` (`Authorization: Bearer <token>`) authenticates **App-to-Core** requests (`RuangKitCoreClient` → Core `/api/v1/*`), NOT Core-to-App. Because Cloud App enforces SSRF protection blocking private/LAN IPs, `http`/`hybrid` mode requires Core to be exposed via a public HTTPS domain.

## 3. Authentication & Authorization Matrix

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

## 4. Resource Bounds & Defaults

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

## 5. Artifact-Only Deployment, Backup & Rollback

1. **Publish Candidates (Owner Approval Required):**
   - App: Dispatch `.github/workflows/release-server.yml` (`ref: dev`, `version_tag: vX.Y.Z-rc.1`, `publish_ghcr: true`).
   - Core (independent version): Tag and dispatch `.github/workflows/release-core.yml` (`release_tag: vA.B.C`).
2. **Pull & Configure App (No Source Checkout):**
   - Extract `ruangkit-app-ops-<app_version>.tar.gz` (verify `sha256sum -c ruangkit-app-ops-<app_version>.tar.gz.sha256`) and create `.env`:
     - `RUANGKIT_SERVER_IMAGE=ghcr.io/farismnrr/ruangkit-server@sha256:<digest>`
     - `POSTGRES_PASSWORD=<openssl rand -hex 24>` (URL-safe hex/alphanumeric; avoid `@`, `:`, `/`, `?`, `#`)
     - `RUANGKIT_SECRET_KEY=<openssl rand -base64 32>` (back up separately!)
     - `PUBLIC_BASE_URL=https://your-app-domain.example`
     - `TRUSTED_PROXY=<exact-reverse-proxy-peer-ip-or-cidr>` (e.g. `127.0.0.1` for host proxy or exact proxy container IP; never `*` or `true`)
     - `PG_SSL_MODE=disable` (only on the private `ruangkit_internal` compose network; for external PG set `PG_SSL_MODE=verify-full` + `PG_SSL_CA_PATH`, and never put `ssl*` parameters in `DATABASE_URL`).
3. **Start & Verify App:**
   - `docker compose -f docker-compose.prod.yml config -q`
   - `docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`
   - Verify `curl -fsS http://127.0.0.1:3000/api/ready` returns `{"status":"ready",...}`.
4. **Backup & Staged Restore (Private `ruangkit_backups:/backups` Volume, `uid 1000`):**
   - Backup (while running or stopped):
     `docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint node server scripts/pg-backup.mjs backup --database-url "$DATABASE_URL" --out-dir /backups`
   - Staged Restore (stop `server` before mutating live DB):
     `docker compose -f docker-compose.prod.yml stop server`
     `docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint node server scripts/pg-backup.mjs restore --dump /backups/<file>.dump --staged-url "$STAGED_DATABASE_URL" --live-url "$DATABASE_URL"`
     `docker compose -f docker-compose.prod.yml up -d server`
5. **Rollback:**
   - Run `docker compose -f docker-compose.prod.yml stop server`, restore the pre-upgrade `.dump` into a clean DB using the `run --rm ... pg-backup.mjs restore` command above, pin `RUANGKIT_SERVER_IMAGE` back to the prior `@sha256:<digest>`, and run `docker compose -f docker-compose.prod.yml up -d server`.

## 6. Incident Troubleshooting

- **DB Down**: `/api/ready` returns `503` (`database: unavailable`). Restore PG; `/api/ready` recovers to `200`.
- **Core / Cloud Broker Offline**: `/api/ready` stays `200`; Workspace/Hardware UI reports `disconnected`/`error`.
- **Revoked Session / Replay**: Replay revokes only that refresh family + its access sessions and closes its WS sockets (`1008`). Re-login via `/api/auth/login`.
- **Failed Migration**: Startup closes pool/listeners and exits `1`. Restore backup before retrying.
- **Partial-Hour Crash Loss**: Only completed UTC hours flush (`flushCompletedHours`); in-progress hour buckets are not fabricated.

## 7. Owner Real-Device E2E Handoff Checklist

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
