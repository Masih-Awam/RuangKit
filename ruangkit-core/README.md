# RuangKitCore (Headless Edge Gateway — Go + SQLite + Dual MQTT + TUI)

Standalone headless 1-door device controller (**Cloud MQTT + Local MQTT/Tuya/Zigbee + local REST**, zero browser Web UI & zero WebSocket) exposing **only `CORE_PORT` (`8080`)** to the host. Internal **Mosquitto (Local MQTT)** and **Zigbee2MQTT** run inside the isolated `core_net` Docker network without exposing any host ports.

## Traffic Flow
```text
RuangKit Cloud ──(Cloud MQTT Broker)──▶ RuangKitCore ──(Local MQTT / Tuya LAN / Tuya Cloud / Zigbee)──▶ Device
```

All configuration, token generation, live log inspection, device actions, and SQLite inspection are done via **`ruangkit-core tui`** or **`ruangkit-core env`**.

## Architecture
- **Headless Core Daemon (`ruangkit-core serve`)**: Pure-Go (`CGO_ENABLED=0`) dual MQTT uplink/downlink bridge + local REST admin API — runs natively on **Linux, macOS, and Windows** with zero Docker required (direct LAN UDP 6666/6667 Tuya discovery & USB Zigbee dongle access).
- **Interactive Terminal UI (`ruangkit-core tui`)**: 6-tab keyboard-driven TUI (`1:Overview`, `2:.env Config`, `3:Live Logs`, `4:Devices`, `5:DB & Console`, `6:Install & Addons`) that manages `.env`, native OS background services (`systemd` / `launchd` / Windows Task Scheduler), native **Mosquitto** (`127.0.0.1:1883`), native **Zigbee2MQTT**, **Cloudflared**, and one-key **Self-Updates**.
- **Broker 1 — Cloud MQTT Broker** (`CLOUD_MQTT_URL`): Outbound TLS (`mqtts://...`) linking **RuangKitCore** ↔ **RuangKit Cloud** via isolated topics (`ruangkit/v1/cores/<coreKey>/{state,telemetry,cmd,ack}`) with telemetry coalescing (`CLOUD_MQTT_COALESCE_MS=120`).
- **Broker 2 — Local MQTT Broker** (`mqtt://127.0.0.1:1883`): Strictly loopback-only Mosquitto shared with native Zigbee2MQTT.
- **Tuya Cloud + Tuya Local**: Managed directly inside `ruangkit-core` with embedded SQLite (`modernc.org/sqlite`).

## Native Quick Install (Zero Docker — Recommended)

Download the installer directly from **RuangKit Cloud → Settings → RuangKitCore Installer**, or run the one-line command:

- **Linux & macOS (`amd64` / `arm64`)**:
  ```bash
  curl -fsSL https://<your-ruangkit-cloud>/api/installer/core/install.sh | sh
  ```
- **Windows (PowerShell)**:
  ```powershell
  irm https://<your-ruangkit-cloud>/api/installer/core/install.ps1 | iex
  ```

The installer installs `ruangkit-core`, initializes your native data folder and `.env` (`0600`), and launches **`ruangkit-core tui`**. Press **`6`** (`Install & Addons`) inside the TUI to:
- Install/start the native background service (`systemd` / `launchd` / Windows Task Scheduler)
- Install native **Mosquitto** (bound strictly to `127.0.0.1:1883`)
- Install native **Zigbee2MQTT** (with automatic USB coordinator serial port detection)
- Install **Cloudflared** tunnel
- Check & apply direct self-updates from RuangKit Cloud (`c` / `u`)

### Prebuilding Static Release Binaries (Optional)
To serve instant prebuilt binaries (zero Go needed on target machines) from RuangKit Cloud:
```bash
sh ruangkit-core/installer/build-release.sh
```
This builds static `CGO_ENABLED=0` binaries for `linux/darwin/windows` (`amd64`/`arm64`) into `ruangkit-core/dist/` with `SHA256SUMS`.

## Optional Docker Compose Deployment
If you still prefer containers, `docker-compose.yml`, `docker-compose.lan.yml` (Linux `network_mode: host` for Tuya UDP 6666/6667), and `docker-compose.usb.yml` remain available:
```bash
cd ruangkit-core
docker compose -f docker-compose.yml -f docker-compose.lan.yml up -d --build
```

## CLI Subcommands
- `ruangkit-core` / `ruangkit-core serve` — Run headless Dual-MQTT + local REST daemon
- `ruangkit-core tui [--env .env] [--url http://127.0.0.1:8080] [--token ...]` — Interactive 6-tab Terminal UI
- `ruangkit-core setup [--cloud-url URL] [--cloud-mqtt MQTTS_URL] [--service] [--mosquitto] [--zigbee2mqtt]` — Native first-run setup
- `ruangkit-core service <install|start|stop|restart|status|uninstall>` — Manage native OS background service (`systemd` / `launchd` / Windows Task Scheduler)
- `ruangkit-core addon <list|install|start|stop|restart|update|uninstall> [mosquitto|zigbee2mqtt|cloudflared]` — Manage native addons without Docker
- `ruangkit-core update [--check] [--url URL]` — Check & apply self-update from RuangKit Cloud
- `ruangkit-core version` — Print Core version & OS/Arch
- `ruangkit-core env <init|list|set|gen-token>` — Manage `.env` secrets atomically (`0600`)

## Local REST API Endpoints (Admin / TUI)
- `GET /` — Headless JSON service metadata & endpoint index
- `GET /health` — Health, Cloud/Local MQTT, Tuya & Zigbee status
- `GET /openapi.json` — OpenAPI 3.1.0 specification covering REST + Non-REST channels (`Cloud MQTT`, `Local MQTT`, `Zigbee2MQTT`, `Tuya Local/Cloud`, `CLI/TUI`)
- `GET /api/v1/state` — Full snapshot (`cloudMqttStatus`, `mqttStatus`, Tuya, Zigbee, logs)
- `GET /api/v1/logs?module=&level=&limit=` — SQLite logs (Bearer)
- `GET /api/v1/admin/db?table=&limit=` — Sanitized SQLite table inspector (Bearer)
- `POST /api/v1/admin/console` — Safe allowlisted console (`help`, `status`, `cloud-mqtt status`, `mqtt status`, `db tables`, `tuya list`, `z2m list`) (Bearer)
- `POST /api/v1/cloud-mqtt/configure` — Configure Cloud MQTT uplink & `coreKey`
- `POST /api/v1/mqtt/configure` & `POST /api/v1/mqtt/publish` — Internal Local MQTT config & command
- `POST /api/v1/tuya/*` & `POST /api/v1/zigbee/*` — Device control
