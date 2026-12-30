# RuangKit Core — Agent Operation Guide

Verified against `ruangkit-core` v1.3.0 on Linux (2026-12-30). This guide is for
agents and scripts that operate an existing Core through its CLI, REST API, and
OpenAPI document. It does not introduce MCP servers, AI SDKs, or extra
dependencies.

Core is standalone and local-first: SQLite is the source of truth, optional
integrations are off by default, and every `/api/v1/*` route requires a bearer
token. Never invent device DPS, capability IDs, or state values; discover them
from Core first.

## 1. Build, setup, and run

```bash
# From ruangkit-core/
cargo build --bin ruangkit-core            # target/debug/ruangkit-core
cargo build --release --bin ruangkit-core  # target/release/ruangkit-core
```

Initialize a standalone instance (non-interactive; creates `.env`, secrets, and
SQLite without printing secrets):

```bash
./target/debug/ruangkit-core setup --env /path/to/.env
```

`setup` generates `CORE_AUTH_TOKEN`, `CLOUD_MQTT_CORE_KEY`, `LOCAL_MQTT_USER`,
`LOCAL_MQTT_PASS`, and `RUANGKIT_SECRET_KEY` when absent. On Unix `.env` and
SQLite plus its `-wal`/`-shm` sidecars are `0600`, and Core creates a missing DB
directory with `0700`; the native installer also creates its data directory with
`0700`.

Start the daemon in the foreground (`serve` takes no flags; select the env
file with `RUANGKIT_ENV_PATH`):

```bash
RUANGKIT_ENV_PATH=/path/to/.env ./target/debug/ruangkit-core serve
```

Defaults: `CORE_BIND_HOST=127.0.0.1`, port `8080` (`PORT` or `CORE_PORT`).
`GET /health` is unauthenticated and returns `{"status":"ok","timestamp":...}`.
`ruangkit-core healthcheck` probes it with the same env/port resolution.

Configuration precedence:

1. Process environment variables (always win).
2. The env file selected by `--env PATH` on CLI subcommands that accept it
   (`env`, `setup`, `service`, `update`, `install`, and all standalone
   `devices`/`integration`/`tokens`/`identity` commands) or by
   `RUANGKIT_ENV_PATH`.
3. `.env` in the current working directory when `RUANGKIT_ENV_PATH` is unset.

Always pass `--env /absolute/path/.env` (or export `RUANGKIT_ENV_PATH`) when
running from outside the data directory so CLI commands and the daemon resolve
the same SQLite DB and tokens.

## 2. Authentication

```bash
ENV=/path/to/.env
# Read the admin token into a variable without echoing it.
TOKEN="$(ruangkit-core env get --env "$ENV" --reveal CORE_AUTH_TOKEN)"
curl -sS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/devices
```

- `CORE_AUTH_TOKEN` is the admin token. `env list`/`env get` mask it unless
  `--reveal` is passed.
- Optional env tokens: `CORE_READ_TOKEN`, `CORE_CONTROL_TOKEN`.
- Persisted scoped tokens are stored as SHA-256 hashes in SQLite. Create one
  with the CLI; the secret is written only to the mode-`0600` output file and is
  never printed to stdout:

```bash
ruangkit-core tokens create --env "$ENV" --name agent-read --scope read \
  --output /run/secrets/ruangkit-read.token   # must not already exist
ruangkit-core tokens list --env "$ENV"
ruangkit-core tokens revoke --env "$ENV" tok_<32-hex-id>
READ_TOKEN="$(cat /run/secrets/ruangkit-read.token)"
```

Scope rules (verified):

- `read`: `GET` `/api/v1/devices*`, `/api/v1/adapters`, `/api/v1/capabilities`,
  `/api/v1/state`, `/api/v1/logs`.
- `control`: everything `read` allows plus `POST
  /api/v1/devices/{id}/command` and `GET /api/v1/commands/{id}`.
- `admin`: all routes, including `tokens`, `admin/*`, integrations, and legacy
  configure/control routes.

A read token gets `403` for commands and command status; a control token gets
`403` for admin routes. Missing/invalid tokens get `401` with
`application/problem+json` and `WWW-Authenticate: Bearer`.

## 3. CLI conventions

All standalone commands (`devices`, `integration`, `tokens`, `identity`) accept
`--env PATH` anywhere in their arguments (or read `RUANGKIT_ENV_PATH`). They:

- write JSON to stdout for `devices`, `integration`, `tokens list`, and
  `identity show` (configuration notices go to stderr, keeping stdout parseable;
  `tokens create` and `identity regenerate` print short human text and never the
  secret);
- reject unknown/duplicate options and malformed IDs before contacting Core;
- use exit code `0` on success, `1` for runtime/HTTP/file failures, and `2` for
  invalid command usage (bad flags, IDs, or arguments).

Run `ruangkit-core <command> help` for each command's exact syntax. Device and
command IDs are opaque: device IDs are `d_<24 lowercase alphanumeric>`, command
IDs are `cmd_<32 hex>`, token IDs are `tok_<32 hex>`. Profile/registration JSON
can be passed as a file path or `-` for stdin.

## 4. Device discovery

Through a running Core (CLI wraps the same REST endpoints):

```bash
ruangkit-core devices adapters --env "$ENV"
ruangkit-core devices capabilities --env "$ENV"
ruangkit-core devices list --env "$ENV" --limit 50
ruangkit-core devices get <deviceId> --env "$ENV"
ruangkit-core devices state <deviceId> --env "$ENV"
```

`devices adapters` reports `tuya_local`, `tuya_cloud`, `zigbee`, and
`generic_mqtt` with `configured`, `health`, `status`, supported operations, and
device counts. `devices list` supports `--adapter`, `--type`,
`--availability online|offline|unknown|stale`, `--limit 1-200`, and `--cursor`
(pass the response's `nextCursor`). `devices get` includes the full
capabilities and current state; `devices state` returns the confirmed state
view with `revision`, `observedAt`, `availability`, and `stale`.

Independent devices that speak MQTT JSON can be registered explicitly:

```bash
cat > device.json <<'JSON'
{
  "nativeId": "desk-lamp-1",
  "name": "Desk Lamp",
  "type": "light",
  "capabilities": [
    {
      "id": "power",
      "kind": "property",
      "access": "read_write",
      "valueType": "boolean",
      "mapping": { "stateTopic": "home/desk-lamp/state", "commandTopic": "home/desk-lamp/set" }
    },
    {
      "id": "brightness",
      "kind": "property",
      "access": "read_write",
      "valueType": "number",
      "unit": "%",
      "min": 0,
      "max": 100,
      "step": 1,
      "mapping": { "stateTopic": "home/desk-lamp/state", "commandTopic": "home/desk-lamp/set", "valuePath": "brightness" }
    }
  ]
}
JSON
ruangkit-core devices register-generic device.json --env "$ENV"
ruangkit-core devices remove <deviceId> --env "$ENV"
ruangkit-core devices restore <deviceId> --env "$ENV"
```

Generic registration requires an explicit configured `nativeId`; registration
creates a stable `d_*` ID and marks the device `online` initially. Removal is a
tombstone (not a hard delete) and `restore` brings it back. For Tuya/Zigbee,
configure the adapter first (see `docs/standalone-core-architecture.md` and the
legacy REST routes in `/openapi.json`) and rely only on observed capabilities.

## 5. Capability inspection

The global catalog is `GET /api/v1/capabilities` (`devices capabilities`). A
device's supported capabilities are in `devices get` / `GET /api/v1/devices/{id}`.
Each capability has `id`, `kind` (`property`/`action`/`telemetry`), `access`
(`read_only`/`write_only`/`read_write`), `valueType`
(`boolean`/`number`/`string`/`object`), optional `unit`, `min`, `max`, `step`,
`enum`, `fields`, and `deviceClass`.

Examples of accepted values: `power` boolean (`true`/`false`), `brightness`
number 0-100, `color_temperature` number 1000-10000 K, `color_rgb` object
`{"r":255,"g":128,"b":0}`, `temperature` number °C. Read-only capabilities reject
commands with `422`.

## 6. Device control and command verification

```bash
ruangkit-core devices command <deviceId> power true --env "$ENV"
# Optional explicit idempotency key and endpoint:
ruangkit-core devices command <deviceId> brightness 80 \
  --request-id agent-lamp-1 --endpoint main --env "$ENV"
# Poll the command journal until a terminal status appears:
ruangkit-core devices command-status <commandId> --env "$ENV"
# Then read the confirmed device state:
ruangkit-core devices state <deviceId> --env "$ENV"
```

The third positional value is JSON: quote strings (`'"warm"'`), booleans as
`true`/`false`, numbers as-is, objects as JSON. Without `--request-id` the CLI
generates `cli-<uuid>`. The REST equivalent is:

```bash
curl -sS -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"requestId":"agent-lamp-1","capability":"brightness","value":80}' \
  "http://127.0.0.1:8080/api/v1/devices/$DEVICE/command"
# 202 = accepted for async dispatch; 200 + "idempotentReplay":true = same
# principal + requestId + payload replay.
curl -sS -H "Authorization: Bearer $TOKEN" \
  "http://127.0.0.1:8080/api/v1/commands/$COMMAND"
```

Command journal statuses: `accepted` -> `dispatched` -> terminal
`confirmed` | `failed` | `timeout` | `unknown`. Acceptance is not confirmation:
poll `devices command-status` (or `GET /api/v1/commands/{id}`) and verify
`devices state` / `command status=confirmed`. Reusing a `requestId` with the same
principal+payload returns the original command with `200` and
`idempotentReplay: true`; reusing it with a different payload returns `409`.
Invalid/unknown/read-only/out-of-range capabilities or values return `422`;
an unconfigured/broken adapter returns `503`; unknown/tombstoned devices return
`404`. Commands expire after `CORE_COMMAND_RETENTION_SECONDS` (default 3600).

## 7. REST and OpenAPI

- `GET /openapi.json` returns the OpenAPI 3.1.0 contract; fetch it at runtime
  rather than guessing schemas. `GET /` lists service metadata and endpoints.
- All `/api/v1/*` calls use `Authorization: Bearer <token>`. Mutating calls use
  `Content-Type: application/json`.
- Errors are RFC 9457 `application/problem+json` with `type`, `title`, `status`,
  `detail`, and `traceId`; `traceparent` is propagated in requests/responses.
- Prefer `curl -sS` and parse JSON; do not assume human formatting is stable.
- Useful checks: `GET /api/v1/state` (redacted snapshot), `GET
  /api/v1/logs?limit=...`, `GET /api/v1/admin/db?table=...` (admin scope).

## 8. Integrations, tokens, identity

```bash
ruangkit-core integration status --env "$ENV"
# Credentials never as CLI arguments: use mode-0600 files or env vars
# NORTHBOUND_MQTT_USERNAME / NORTHBOUND_MQTT_PASSWORD.
ruangkit-core integration configure-mqtt --env "$ENV" \
  --url mqtt://192.168.1.10:1883 --username-file /run/secrets/mqtt-user \
  --password-file /run/secrets/mqtt-pass --enable
ruangkit-core integration configure-ha --env "$ENV" --enable \
  --prefix homeassistant --status-topic homeassistant/status --export-zigbee false
ruangkit-core identity show --env "$ENV"
ruangkit-core identity regenerate --env "$ENV" --confirm
```

Northbound MQTT requires authentication for LAN `mqtt://` and `mqtts://` for
public/WAN brokers; Home Assistant discovery requires northbound MQTT to be
enabled first. Restart a running Core service after saving integration changes
(CLI writes the same SQLite config the API uses). `identity regenerate` changes
the opaque `coreId`; it is only for deliberate clones and requires manual
cleanup of old broker retained topics.

## 9. Troubleshooting

| Symptom | Cause / action |
| --- | --- |
| `Could not reach the local Core API at ...` | Start `ruangkit-core serve` with the same `--env`/`RUANGKIT_ENV_PATH`; check `CORE_PORT`/`PORT`; with TLS set `CORE_LOCAL_URL` to the HTTPS URL. |
| Exit code `2` | Invalid CLI usage (unknown flag, duplicate option, bad ID, bad JSON value). Fix the argument; no request was sent. |
| `401 Unauthorized` | Missing/invalid/revoked bearer token or wrong `.env` selected. Check `env get --reveal CORE_AUTH_TOKEN` and pass `--env`. |
| `403 Forbidden` | Token scope too narrow (`read` for command/status, `control` for admin routes) or token revoked. Issue a new scoped token. |
| `404` device/command | Unknown, expired command, or tombstoned device. Use `devices list` and `devices restore`. |
| `422` capability/value | Capability missing, read-only, below/above min/max, or wrong JSON type. Re-read `devices get`. |
| `409` request ID conflict | Same `requestId` used with a different payload. Use a new request ID. |
| `503` adapter unavailable | Adapter not configured or broker unreachable. Check `devices adapters`, `integration status`, broker URL/credentials and logs. |
| `invalid device ID` | Use the opaque `d_*` ID from `devices list`, not native vendor IDs. |
| Integration saved but not applied | Restart the Core process/service; check `integration status` `status`/`error` and `/api/v1/logs`. |
| Broker URL changed while old broker unreachable | Old retained topics require documented manual cleanup; check `pendingCleanupCount` in integration status. |
| SQLite busy / wrong data | Run one Core process per DB file; keep WAL sidecars on local persistent storage; preserve `RUANGKIT_SECRET_KEY` with backups. |

## 10. Verification commands

From the repository root:

```bash
npm run lint && npm test
npm run check:lines && npm run test:scripts
npm run test:mosquitto        # real authenticated Mosquitto runtime test
npm run test:homeassistant    # real HA + Mosquitto runtime test
npm run test:resource-sim
cd ruangkit-core
cargo fmt --all --check
cargo check --locked --workspace --all-targets
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
cargo audit
```

Focused crate checks use Cargo workspace selection, e.g.:
`cargo test --locked -p rk-adapter-tuya-local`.

See `README.md`, `../docs/standalone-core-architecture.md`,
`../docs/integrations/mqtt-contract.md`, and
`../docs/integrations/home-assistant.md` for protocols and migrations.
