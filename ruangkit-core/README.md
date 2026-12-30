# RuangKitCore (Rust Headless Edge Gateway)

Standalone headless edge gateway written in Rust (Tokio + Axum + rusqlite +
rumqttc + ratatui) with Cloud MQTT uplink/downlink, Local MQTT, Tuya Local/Cloud,
Zigbee2MQTT integration, and a local admin REST API.

## Architecture

The Cargo workspace keeps the root `ruangkit-core` package (library, binary
`ruangkit-core`, compatibility module re-exports and runtime composition) with
focused member crates under `crates/`: `rk-domain`, `rk-security`, `rk-storage`,
`rk-adapter-tuya-local`, `rk-adapter-tuya-cloud`, `rk-mqtt`,
`rk-integration-ha`, `rk-application` and `rk-integration-northbound`. Each
crate owns its dependencies and mirrored `test/` suite; see
[`../docs/modular-architecture.md`](../docs/modular-architecture.md) for the
dependency policy and focused commands.

- **Runtime (`ruangkit-core serve`)**: Async Rust daemon using `axum` for the
  local REST API, `rusqlite` (bundled SQLite) for persistence, `rumqttc` with
  `rustls` for MQTT, and `reqwest` with `rustls` for Tuya Cloud. Native TLS is
  available with `CORE_TLS_CERT`/`CORE_TLS_KEY`; the default bind address is
  loopback (`CORE_BIND_HOST=127.0.0.1`).
- **Dashboard (`ruangkit-core tui`)**: Ratatui/crossterm dashboard that shows
  configuration, storage path, and device counts; `r` refreshes and `q`/Esc
  quits.
- **Local SQLite only**: all state is stored in a single local SQLite file
  (`CORE_DB_PATH`, default `./data/ruangkit-core.db`) with WAL mode, private
  `0600` file/sidecar permissions on Unix, and AES-256-GCM encryption for stored
  secrets using `RUANGKIT_SECRET_KEY`. There is no cloud database
  synchronization or managed database service. See
  [`../docs/local-sqlite-persistence.md`](../docs/local-sqlite-persistence.md)
  for the single-instance constraint, migration from legacy GCS snapshots, and
  local backup/restore procedures.
- **Cloud MQTT**: Outbound TLS only (`mqtts://` or `wss://`) on isolated topics
  `ruangkit/v1/cores/<coreKey>/{state,telemetry,cmd,ack}` with telemetry
  coalescing and bounded queues. Command envelopes can be verified with
  `CLOUD_MQTT_COMMAND_KEY` using HMAC-SHA256 + replay protection.
- **Local MQTT**: Loopback-only broker shared with Zigbee2MQTT; credentials are
  generated during setup and stored encrypted in SQLite.
- **Tuya**: Tuya Local v3.3 (AES-ECB + CRC32), v3.4 (session negotiation + HMAC),
  and v3.5 (AES-GCM) over TCP with strict private-IP enforcement; Tuya Cloud
  OpenAPI v2.0 with bounded responses and status checks.
- **Mosquitto / Zigbee2MQTT containers**: `docker-compose.yml` pins image
  digests, disables anonymous Mosquitto access, generates a password/ACL file,
  drops all capabilities, enables `no-new-privileges`, uses read-only roots, and
  runs as non-root users.

## Persistence and Docker

The Compose deployment keeps Core state on the `core_data` named volume mounted
at `/app/data` (`CORE_DB_PATH=/app/data/ruangkit-core.db`). Keep that volume
across redeployments and run only one Core container per volume.

The repository intentionally provides only the hardened bridge Compose profile;
the previous host-network override was removed because it broadened network
exposure. Docker bridge networking cannot receive LAN UDP broadcast discovery.
Use the native binary/installer for automatic Tuya LAN discovery, or connect to
a known Tuya device IP over TCP port 6668 when running Core in Docker. An
optional `docker-compose.usb.yml` override attaches a USB Zigbee coordinator to
the Zigbee2MQTT container.

For backup/restore, stop the Core service and use `.backup` or copy the database
with its WAL/SHM sidecars into private storage while preserving
`RUANGKIT_SECRET_KEY`; full procedures and legacy GCS snapshot migration steps
are documented in
[`../docs/local-sqlite-persistence.md`](../docs/local-sqlite-persistence.md).

## Installation

Download a prebuilt signed release from GitHub Releases through RuangKit Cloud
(Settings → RuangKitCore Installer) or run:

- **Linux & macOS**:
  ```bash
  curl -fsSL https://<your-ruangkit-cloud>/api/installer/core/install.sh | sh
  ```
- **Windows (PowerShell)**:
  ```powershell
  irm https://<your-ruangkit-cloud>/api/installer/core/install.ps1 | iex
  ```

Remote installs require HTTPS, a pinned Ed25519 public key, a valid signed
`SHA256SUMS`, and a matching binary checksum. `--build-from-source` performs an
explicit local Cargo build for development and does not bypass remote
verification.

### Building locally

```bash
cd ruangkit-core
cargo build --release --bin ruangkit-core
```

Release artifacts (Linux/macOS/Windows amd64/arm64 plus `.deb`) are produced by
`installer/build-release.sh` or the manually dispatched
`.github/workflows/release-core.yml`, which runs format, clippy, tests, and
`cargo audit` gates before signing checksums and publishing attested artifacts.
Release and CI workflows do not run automatically on push or tags; maintainers
trigger them explicitly. The release workflow reads the base64 Ed25519
seed from the repository secret `CORE_SIGNING_KEY` and verifies that its derived
public key matches the pins in `installer/install.sh` and `installer/install.ps1`.
`CORE_SIGNING_PUBLIC_KEY` can be passed to Docker builds to embed the same trust
anchor in the self-updater; without it, updates fail closed.

## CLI Subcommands
- `ruangkit-core` / `ruangkit-core serve` — run the headless daemon (select `.env` with `RUANGKIT_ENV_PATH`)
- `ruangkit-core tui` — open the terminal dashboard
- `ruangkit-core setup [--env .env] [--cloud-url URL] [--cloud-mqtt MQTTS_URL] [--service] [--mosquitto] [--zigbee2mqtt]` — initialize local storage, `.env`, tokens, and optional services
- `ruangkit-core service <install|start|stop|restart|status|uninstall>` — manage the native service (systemd user unit, launchd agent, or Windows service)
- `ruangkit-core addon <list|install|start|stop|restart|update|uninstall> [mosquitto|zigbee2mqtt|cloudflared]` — manage preinstalled addon services on Linux/systemd (packages must be installed first)
- `ruangkit-core update [--check] [--url URL]` — verify and apply signed self-updates from GitHub Releases
- `ruangkit-core env <init|list|set|get|gen-token|path> [--env .env] [--reveal]` — manage `.env` atomically with secrets redacted by default
- `ruangkit-core devices <adapters|capabilities|list|get|state|command|command-status|remove|restore|profile|register-generic> [--env .env]` — discover, inspect, control, and verify devices through the local REST API (strict flags, JSON on stdout)
- `ruangkit-core integration <status|configure-mqtt|configure-ha> [--env .env]` — inspect and configure northbound MQTT / Home Assistant export (credentials via mode-0600 files or env, never arguments)
- `ruangkit-core tokens <create|list|revoke> [--env .env]` — issue scoped tokens (secret written only to a new 0600 file), list metadata, or revoke
- `ruangkit-core identity <show|regenerate --confirm> [--env .env]` — inspect or deliberately rotate the public `coreId`
- `ruangkit-core version` — print version
- `ruangkit-core healthcheck` — container health probe

Standalone commands exit `0` on success, `1` on runtime/HTTP/file failures, and
`2` on invalid usage. See [`AGENTS.md`](AGENTS.md) for the verified agent and
automation guide (authentication, discovery, capabilities, control,
verification, JSON handling, and troubleshooting).

## Local REST API

All `/api/v1/*` routes require `Authorization: Bearer <CORE_AUTH_TOKEN>`.

- `GET /` — service metadata and endpoint index
- `GET /health` — minimal health response (`status`, `timestamp`)
- `GET /openapi.json` — OpenAPI 3.1.0 specification
- `GET /api/v1/devices`, `GET /api/v1/devices/{id}`, `GET /api/v1/devices/{id}/state` — canonical inventory and confirmed state
- `POST /api/v1/devices/{id}/command`, `GET /api/v1/commands/{id}` — idempotent command submission and journal status
- `GET /api/v1/adapters`, `GET /api/v1/capabilities` — adapter health and capability catalog
- `GET /api/v1/integrations`, `PUT /api/v1/integrations/{mqtt,home-assistant}` — redacted integration status and configuration
- `GET/POST /api/v1/tokens`, `DELETE /api/v1/tokens/{id}` — scoped persisted token metadata and management
- `GET /api/v1/state` — redacted state snapshot
- `GET /api/v1/logs?module=&level=&limit=` — SQLite logs
- `GET /api/v1/admin/db?table=&limit=` — sanitized SQLite table inspector
- `POST /api/v1/admin/console` — allowlisted administrative commands
- `POST /api/v1/cloud-mqtt/configure` — configure Cloud MQTT
- `POST /api/v1/mqtt/configure`, `POST /api/v1/mqtt/publish` — local MQTT
- `POST /api/v1/tuya/*` and `POST /api/v1/zigbee/*` — device control

Errors use RFC 9457 problem+json responses with W3C `traceparent` propagation.


## Standalone / vendor-agnostic Core (issue #2)

RuangKit Core boots and operates without RuangKit Web, accounts, cloud enrollment
or internet. Local SQLite is the source of truth; generic MQTT and Home Assistant
are optional and disabled by default.

- Canonical model: opaque persisted `coreId` (`c_*`), stable device IDs (`d_*`),
  per-device revision/observedAt/availability (online/offline/unknown/stale),
  explicit capability mappings, tombstones for removed devices.
- Universal REST (additive, under `/api/v1`): `GET /devices`, `GET /devices/{id}`,
  `GET /devices/{id}/state`, `POST /devices/{id}/command`,
  `GET /commands/{id}`, `GET /adapters`, `GET /capabilities`; admin profile,
  removal/restore, generic MQTT registration, association, integration config
  and scoped token endpoints. Errors use RFC 9457 `problem+json`; OpenAPI is
  generated from schemas (`/openapi.json`).
- Auth scopes: `CORE_AUTH_TOKEN` remains admin; optional `CORE_READ_TOKEN`,
  `CORE_CONTROL_TOKEN`, and hashed persisted tokens via
  `ruangkit-core tokens create --name NAME --scope read|control|admin --output FILE`
  (secret written only to a 0600 file).
- CLI: `ruangkit-core devices <list|get|state|command|remove|restore|profile|register-generic>`,
  `ruangkit-core integration <status|configure-mqtt|configure-ha>`,
  `ruangkit-core tokens <create|list|revoke>`,
  `ruangkit-core identity <show|regenerate --confirm>`.
- Northbound MQTT: `PUT /api/v1/integrations/mqtt` or
  `integration configure-mqtt`; namespace `ruangkit/v1/gateways/{coreId}`;
  AsyncAPI in [`contracts/asyncapi.yaml`](contracts/asyncapi.yaml) and fixtures
  in [`contracts/fixtures/`](contracts/fixtures/).
- Home Assistant: optional native MQTT Discovery + JSON light/switch/sensor/
  binary_sensor/event translation via `PUT /api/v1/integrations/home-assistant`
  or `integration configure-ha`; requires the northbound MQTT broker.

Documentation: [architecture ADR](../docs/standalone-core-architecture.md),
[MQTT contract](../docs/integrations/mqtt-contract.md),
[Home Assistant](../docs/integrations/home-assistant.md),
[Mosquitto ACL](../docs/integrations/mosquitto-acl.example),
[Node-RED flow](../docs/integrations/node-red-flow.json),
[openHAB Thing](../docs/integrations/openhab-mqtt-thing.md), and
[local SQLite persistence/backup](../docs/local-sqlite-persistence.md).

Known validation gaps: physical Tuya/Zigbee hardware, live Zigbee2MQTT
coexistence, native Windows/macOS installer lifecycle, release-signature
production, and end-to-end installed-updater verification remain Partial/Blocked
in this environment and are tracked in issue #3. Deterministic unit/contract
tests plus real Mosquitto/Home Assistant runtime tests, cold Docker
build/runtime checks, and installer validation provide the current evidence; see
[`../docs/standalone-release-notes.md`](../docs/standalone-release-notes.md).
