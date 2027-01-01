# RuangKit Production Readiness & Operations Runbook

> Baseline hardened through `#32`–`#37`. This document describes implemented controls, resource bounds, deployment/upgrade/rollback procedures, troubleshooting, and the owner real-device E2E handoff checklist. It is **not** a production certification until the owner completes the real-device E2E trial.

## 1. Architecture & Threat Model Summary

- **Single Backend Process (`apps/server`)**: Express + WebSocketGateway (`ws`) + `WorkspaceUseCases` + `PostgresDatabase` (`pg` + TimescaleDB 2.18.2 on PG 17). No Redis or multi-replica state is assumed.
- **Edge Core (`ruangkit-core`)**: Independent Rust binary/container with local SQLite WAL storage and scoped bearer tokens (`Read`, `Control`, `Admin`).
- **Tuya Independence**: Tuya Local (LAN TCP 6668 inside Core) and Tuya Cloud (manual sync/refresh) are strictly independent with no automatic fallback or vendor polling.

### Authentication & Authorization Matrix

| Surface | Access Level | Notes |
| --- | --- | --- |
| `GET /.well-known/jwks.json`, `GET /api/auth/jwks.json` | Public | `Cache-Control: no-cache, no-store, must-revalidate` |
| `POST /api/auth/register`, `login`, `refresh`, `logout` | Public + Same-Origin CSRF | `isSameOriginRequest` checks `Sec-Fetch-Site` + `Origin`/`Referer` against `PUBLIC_BASE_URL` / `ALLOWED_ORIGINS`; `ALLOW_PUBLIC_REGISTRATION=false` disables public signup (`403`). |
| `GET /api/health`, `GET /api/ready` | Public | `/api/health` = liveness (`200`); `/api/ready` = DB + signing + `!shuttingDown` (`200`/`503`). |
| `GET /api/installer/core/*` | Public (rate-limited 20/60s/IP) | Path-traversal guarded (`realpathSync` inside `distDir`). |
| `GET /api/auth/me`, `GET /api/v1/history/*`, `PUT /api/v1/history/selection` | Authenticated (`Member` or `Administrator`) | Owner-scoped by verified DB user ID. |
| `GET/POST/PATCH/DELETE /api/cores/:coreId/tuya/ir/(remotes\|codes\|learn\|operations\|commands)/*` | Authenticated + Core Owner | Foreign `coreId` denied (`404`) even for another `Administrator`. |
| `GET /api/admin/traces/:traceId`, `GET /api/cores/:coreId/db`, `POST /api/cores/:coreId/console`, `POST /api/cores/:coreId/tuya/ir/(export\|import*)`, `GET/POST /api/cores/:coreId/tuya/cloud/*` | `Administrator` + Core Owner | Verified against DB role (`userRepo.findById`), not JWT claim alone. |
| WS `adminOnlyActions` (`core:*`, `cloud-mqtt:*`, `mqtt:publish`, `tuya:*`, `zigbee:permit-join`, `device:toggle`, `device:level`, `scene:run`, `automation:test`) | `Administrator` + Core Owner | Idle/revoked/role-changed WS sockets closed (`1008`) on expiry/revalidation; queued frames abort on close. |

## 2. Resource Bounds & Defaults

| Component | Limit / Default | Behavior on Limit |
| --- | --- | --- |
| Auth login/register rate limit | 10 req / 60s per IP & per email; Map cap 4096 keys | `429` + `Retry-After: 60` |
| Auth refresh rate limit | 20 req / 60s per IP | `429` + `Retry-After: 60` |
| `scrypt` password hashing (`N=2^17`, 256 MiB maxmem) | 2 active, 16 pending | `503 auth-overloaded` + `Retry-After: 2` |
| Express JSON body | 512 KiB; max depth 24; no `__proto__`/`constructor`/`prototype` | `413` / `400` |
| WebSocket gateway | 200 clients total, 10/IP, 64 KiB payload, 5s auth timeout, 60 frames/10s, 32 pending frames, 1 MiB send buffer | `429` upgrade or `1008`/`1013` close |
| Per-owner workspace mutation queue | Depth 100 | `429 workspace-busy` |
| History in-memory accumulators | 5000 buckets (`MAX_ACCUMULATORS`) | Oldest evicted + rate-limited `console.warn` |
| PostgreSQL pool (`PostgresConfig.ts`) | `PG_POOL_MAX=10`, `idleTimeout=30s`, `connectTimeout=5s`, `statementTimeout=10s` | Query/connect timeout error |
| Graceful shutdown | 1500ms history flush cap; 4000ms total drain cap | Forces `process.exit(0)` |

## 3. Deployment, Upgrade & Rollback

1. **Secrets**: Generate `RUANGKIT_SECRET_KEY` (`openssl rand -base64 32`) and `CLOUD_MQTT_COMMAND_KEY` (`openssl rand -hex 32`). Store outside git; back up `RUANGKIT_SECRET_KEY` separately (required to decrypt `rksec:v1` DB secrets and backups).
2. **Production Env**:
   - `NODE_ENV=production`
   - `PUBLIC_BASE_URL=https://your-domain.example` (HTTPS origin without credentials; mandatory in production)
   - `TRUSTED_PROXY=loopback` (or explicit reverse-proxy IP/CIDR; never `*` or `true`)
   - `PG_SSL_MODE=verify-full` (with `PG_SSL_CA_PATH` if private CA; use `disable` only on private `docker-compose.postgres.yml` bridge network)
   - Optional: `ALLOW_PUBLIC_REGISTRATION=false` after `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` seeds the first admin.
3. **Database & Migrations**:
   - Start private PostgreSQL (`docker compose -f docker-compose.postgres.yml up -d`).
   - Run `npm run build` and `npm start` (`scripts/start-server.ts`). Migrations `001`–`005` run under `pg_advisory_lock`. Newer incompatible schema versions fail closed at startup.
4. **Backup Before Upgrade & Rollback**:
   - Backup: `node scripts/pg-backup.mjs backup --database-url "$DATABASE_URL" --out-dir ./backups [--container <name>]`
   - Staged restore verification: `node scripts/pg-backup.mjs restore --backup <file.dump> --database-url "$STAGED_URL" [--container <name>]`
   - Rollback: Stop new server, restore pre-upgrade `.dump` to a clean DB (or keep original DB intact if no destructive migration ran), and start the prior release with the matching `RUANGKIT_SECRET_KEY`.
5. **Core Container**: `ruangkit-core/Dockerfile` builds a static musl binary running as non-root `65532:65532` with `/app/ruangkit-core healthcheck`. Use `ruangkit-core/docker-compose.usb.yml` for scoped USB serial access rather than blanket `--privileged`.

## 4. Incident Troubleshooting Runbook

- **DB Down**: `/api/ready` returns `503` (`database: unavailable`). Restore PG connectivity; `/api/ready` recovers to `200` automatically.
- **Core Offline / Cloud Broker Offline**: `/api/ready` stays `200`; Workspace/Hardware UI shows Core/MQTT `disconnected`/`error`. Check Core container health (`docker logs`) and broker TLS/ACL credentials.
- **Expired Auth / Revoked Family**: Refresh replay revokes only that family's refresh + access sessions and closes its WS sockets (`1008`). User re-authenticates via `/api/auth/login`.
- **Failed Migration**: Startup fails closed, closes pool/listeners, and exits non-zero. Inspect sanitized error, restore backup if needed, and fix before restart.
- **Partial-Hour Crash Loss**: Only completed UTC hours are flushed to TimescaleDB (`flushCompletedHours`); an in-progress hour at crash time is not fabricated on restart.
- **Disk Full**: Free disk space on PG volume / Core `/app/data`, verify WAL integrity, and restart.

## 5. Owner Real-Device E2E Handoff Checklist

Execute against disposable test data (never commit or share real credentials):

1. **Core Transports (Direct / Cloud-MQTT / Hybrid)**: Link Core via `core:add` / `core:configure`; verify `core:sync` snapshot, `GET /api/ready` = `200`, and `core_nodes` status.
2. **MQTT MCU Numeric Pin**: Publish telemetry on configured topic; verify WS `telemetry:delta` and `mcu:pin:set` command ack.
3. **Zigbee**: Run `zigbee:permit-join` (`60s`), pair multi-endpoint device, toggle endpoints, verify reported state.
4. **Tuya Local (LAN)**: Run `tuya:local:discover` and `tuya:local:connect` (device ID + local key + IPv4); toggle switch and verify `tuya_local` delta (confirm no Cloud fallback on LAN disconnect).
5. **Tuya Cloud (Manual)**: Configure credentials, run manual `tuya:cloud:sync` and `tuya:cloud:refresh` (mind daily API quota); verify status update.
6. **IR Learn / Send / Import / Export**: Trigger `POST /api/cores/:coreId/tuya/ir/learn`, `send`, `export`, and `import/preview` + `import` with a sample library.
7. **Scenes & Automations**: Create scene + threshold/schedule automation; run `scene:run` and `automation:test`; verify durable slot semantics.
8. **Dashboard Selected Hourly History**: Select numeric sources via `PUT /api/v1/history/selection`, observe samples across a UTC hour boundary, verify `GET /api/v1/history/energy` and `/sensor` show only selected sources.
9. **Reboot / Reconnect / Unknown Command / Backup & Restore**: Restart server/Core, send unknown command (expect `400`/`404` without crash), run `scripts/pg-backup.mjs backup` and `restore` on a disposable DB and verify readback.
