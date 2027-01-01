# Standalone Vendor-Agnostic RuangKit Core — Architecture & Operations (ADR)

Status: accepted for issue #2. Branch: `dev`. This document accompanies the
local-only SQLite decision in [`local-sqlite-persistence.md`](local-sqlite-persistence.md).

## 1. Inventory (baseline before implementation)

- **Adapters:** Tuya Local TCP (v3.3 AES-ECB/CRC32, v3.4 session HMAC, v3.5
  AES-GCM), optional Tuya Cloud OpenAPI v2.0, Zigbee2MQTT over MQTT, and newly
  added explicit generic MQTT devices. No Matter/BLE/Z-Wave/HomeKit adapters
  exist and none are claimed.
- **Shared paths:** all adapters feed one canonical SQLite registry/state
  service (`registry`) and one command router (`command`). REST, generic MQTT
  and Home Assistant call the same router; legacy protocol endpoints and the
  legacy Cloud MQTT bridge continue to work and also update canonical
  observations.
- **Identity & data ownership:** legacy tables are preserved (`mqtt_config`,
  `cloud_mqtt_config`, `tuya_*`, `zigbee_*`, `core_logs`). Additive canonical
  tables: `core_identity`, `devices`, `device_bindings`,
  `device_capabilities`, `capability_mappings`, `device_profiles`,
  `command_journal`, `api_tokens`, `integration_config`,
  `generic_mqtt_devices`, `ha_discovery_manifest`, `mqtt_pending_cleanup`,
  `schema_migrations`. Legacy native IDs stay in `device_bindings`; canonical
  IDs are opaque random `c_<24 hex>` / `d_<24 hex>` values.
- **Public vs secret identity:** `coreId` is public and stable; legacy
  `coreKey`, bearer/admin tokens, Tuya keys, broker passwords and signing keys
  are secret and never appear in public discovery, generic MQTT payloads, HA
  configs or logs. Only hashes of scoped tokens are stored.
- **Errors:** existing `/api/v1/*` routes return RFC 9457 `problem+json`
  (new universal endpoints do; legacy endpoints preserve their JSON error
  envelopes for compatibility).
- **Regression tests:** existing Node and Rust suites remain preserved; tests
  cover registry identity/migrations, command idempotency, scoped auth,
  universal REST, MQTT/HA mapping, CLI argument handling and OpenAPI.

## 2. Decisions

1. **Standalone/headless local-first:** `ruangkit-core` boots with only local
   SQLite and loopback HTTP; no Web account, cloud enrollment, GCS or internet
   is required. Failed optional broker/cloud restores mark adapters degraded
   and never abort local REST startup.
2. **Vendor abstraction:** `domain` types are transport/SQLite/HA/Web
   agnostic. Adapters translate vendor payloads using **explicit mappings**:
   - Tuya Local/Cloud DPS/codes are never guessed; users provide a profile
     mapping capability -> `tuya_local.dp` or `tuya_cloud.code`.
   - Zigbee2MQTT capabilities derive from retained `bridge/devices` `exposes`
     metadata; identity uses IEEE address, not friendly name.
   - Generic MQTT devices use explicit `nativeId`, `stateTopic`,
     `commandTopic`, optional `valuePath`/`payloadTemplate` with validated,
     bounded topics/templates.
3. **Typed state:** state only contains confirmed observed values; unknown is
   absence (never fabricated `0`/`false`). `revision` persists and increments
   only when state/availability changes. `observedAt` is UTC RFC 3339.
   `availability` is online/offline/unknown/stale (stale after
   `DEVICE_STALE_AFTER_SECONDS`, default 300). Pending commands live in the
   journal, separate from reported state.
4. **One command router:** validates capability kind/access/type/range/step/enum,
   enforces per-principal `requestId` idempotency and conflicting-payload 409,
   serializes per device (not globally), rejects commands on removed/read-only
   capabilities, avoids retry of uncertain non-idempotent actions, marks
   `accepted -> dispatched -> confirmed/failed/timeout/unknown`, and only
   confirms from matching observed state.
5. **Optional northbound integrations:** generic MQTT and HA discovery are off
   by default; persisted in local SQLite (`integration_config`), credentials
   AES-256-GCM encrypted. A missing/broken optional integration degrades its
   own status without stopping Core.
6. **Open interfaces:** generated OpenAPI (`/openapi.json`, `utoipa` schemas +
   contract tests), AsyncAPI 3.0 (`ruangkit-core/contracts/asyncapi.yaml`) and
   JSON fixtures (`ruangkit-core/contracts/fixtures/`).
7. **Security preserved:** bearer auth, constant-time token comparison,
   scoped local tokens (read/control/admin; legacy admin token still works),
   TLS-only public/WAN endpoints, SSRF guards, bounded queues/payloads,
   encrypted secrets, private SQLite permissions, no anonymous broker mode.

## 3. Configuration precedence

1. Process environment variables (highest for startup seeding).
2. `.env` file (`RUANGKIT_ENV_PATH`, default `.env`) seeded into unset process
   variables; `ruangkit-core env set` edits `.env` atomically with mode `0600`.
3. Persisted SQLite settings (`integration_config`, adapter config tables).
   Environment variables **seed only when no persisted integration row exists**
   (`INSERT OR IGNORE`), so an existing deployed configuration is never
   silently overwritten by a new environment variable. Admin API (`PUT
   /api/v1/integrations/*`) or CLI (`ruangkit-core integration configure-*`)
   update persisted settings and take effect on restart (API restarts the
   worker immediately).
4. CLI flags override per invocation only where a command accepts them.

Broker URL changes never reuse previously stored credentials on the new
endpoint for both legacy Cloud MQTT and northbound MQTT; credentials must be
explicitly re-entered. Scoped tokens: `CORE_AUTH_TOKEN` (legacy admin),
optional `CORE_READ_TOKEN`, `CORE_CONTROL_TOKEN`, or persisted hashed tokens
created via `ruangkit-core tokens create` / admin API.

## 4. Capability support matrix

| Capability | Canonical | Tuya Local/Cloud | Zigbee2MQTT | Generic MQTT | HA entity |
|---|---|---|---|---|---|
| power | bool, rw | explicit dp/code mapping | binary `state` | explicit | switch/light |
| brightness | 0-100 %, step 1 | explicit mapping + device range | `brightness` exposes (mired/raw range converted) | explicit | JSON light |
| color_temperature | kelvin | explicit mapping | `color_temp` mired->kelvin | explicit | JSON light |
| color_rgb | `{r,g,b}` 0-255 | explicit object mapping | explicit profile mapping | explicit | JSON light color |
| temperature/humidity/battery | °C / % / % | explicit | numeric exposes | explicit `valuePath` | sensor |
| power/energy/voltage/current | W / kWh / V / A | explicit | numeric exposes | explicit | sensor |
| contact/occupancy | bool | explicit | binary exposes | explicit | binary_sensor |
| action | transient event | not exposed unless profile | `action` enum | explicit | event |

Unsupported/unknown capabilities are omitted and cannot be commanded (422).
Read-only sensors reject commands. Multi-endpoint devices use endpoint-scoped
state keys (`endpoint/capability`) and HA entity IDs. Sleeping sensors become
stale after the freshness window and are never shown as online/zero. Tuya
Cloud remains optional and network failures never affect local devices.

## 5. Identity, restore, clone

- `coreId` is generated once with CSPRNG and persisted in `core_identity`;
  device IDs and bindings persist in SQLite and survive rename/restart/reconnect.
- Removing a device tombstones it (`removed=1`), queues retained-topic cleanup,
  preserves historical data, and prevents discovery/sync from recreating it.
  Explicit restore re-enables it; explicit registration re-enrolls generic MQTT.
- **Backup/restore** preserves the same `coreId` (same broker/HA identity).
  Restoring a clone while the original still runs causes a two-instance ID
  collision: stop the original, or for a deliberate second instance run
  `ruangkit-core identity regenerate --confirm`; old broker retained
  info/state/availability/HA discovery topics under the old prefix must be
  cleaned manually on the old broker (never reuse old credentials on a new
  broker). Local backup/restore and legacy GCS snapshot transition procedures
  are in [`local-sqlite-persistence.md`](local-sqlite-persistence.md).

## 6. Lifecycle & deployment scenarios

Order: open SQLite + migrations + seed + identity -> restore optional adapters
(non-fatal) -> expose loopback REST -> start enabled northbound MQTT worker
(with HA optional). Graceful shutdown cancels adapters/workers, publishes
gateway `offline` retained availability and disconnects, and checkpoints WAL.

**(A) Standalone REST-only (no Web, no broker):**
```bash
ruangkit-core setup --env /etc/ruangkit-core.env
RUANGKIT_ENV_PATH=/etc/ruangkit-core.env ruangkit-core serve
# In another shell:
ruangkit-core devices list --env /etc/ruangkit-core.env
ruangkit-core devices capabilities --env /etc/ruangkit-core.env
```

**(B) Core + user-selected authenticated Mosquitto + Home Assistant (no Web,
no external network):** configure broker via admin API or CLI with a mode-0600
credential file, enable HA export (`integration configure-ha --enable`), run
Mosquitto with `allow_anonymous false` and per-client ACLs
([`integrations/mosquitto-acl.example`](integrations/mosquitto-acl.example)),
then configure HA's native MQTT integration against the same broker. See
[`integrations/home-assistant.md`](integrations/home-assistant.md).

**(C) Existing hybrid Web mode:** unchanged. RuangKit Web continues using
`/api/v1/*` and Cloud MQTT `ruangkit/v1/cores/{coreKey}/...`; generic MQTT/HA
use a separate gateway namespace `ruangkit/v1/gateways/{coreId}` and do not
break legacy flows.

## 7. Security / threat model

- **Local REST clients:** bearer token required; loopback default. LAN bind is
  opt-in (`CORE_BIND_HOST`) and should use `CORE_TLS_CERT/KEY` and firewall
  rules. Read tokens cannot control or admin; control tokens cannot admin/raw
  publish/configure; legacy admin token keeps full compatibility. All admin
  tokens/credentials are compared constant-time (or hash lookup for persisted
  scoped tokens). No raw DB inspector, console, MQTT publish/configure or token
  management for read/control clients.
- **Broker:** user-selected; Mosquitto reference config requires
  authentication + ACLs. MQTT 3.1.1 does not authenticate publisher identity to
  subscribers, so command authorization is scoped by broker ACL to the
  `.../devices/+/set` and `.../ha/+/+/set` topics; do not trust payload
  `userId`/`source`. Core never publishes wildcards or forwards arbitrary
  topics; inbound sets reject retained flags, wrong prefixes, cross-core IDs,
  wrong device IDs, expired/stale timestamps, malformed JSON and oversize
  payloads. Legacy remote signed Cloud MQTT path remains intact.
- **Home Assistant:** discovery is published only for export-enabled devices
  (Zigbee defaults off to avoid duplicating Z2M discovery). HA commands are
  explicit absolute sets (no toggle/increment retries) translated to the same
  router with `home-assistant` principal and generated request IDs; no
  optimistic state. Empty retained cleanup removes owned config/state topics.
- **Device firmware / LAN:** Tuya LAN discovery is restricted to private
  subnets and private targets; Zigbee2MQTT bridge metadata is treated as
  input data and validated. No automatic actuation occurs on startup/discovery.
- **Secrets:** encrypted at rest via `RUANGKIT_SECRET_KEY`; redacted in API,
  logs, MQTT/HA payloads and error responses.

## 8. Known limitations & future work

- Real Mosquitto 2.1.4 and Home Assistant 2026.12.4 container runtime tests
  pass locally and in GitHub Actions (`scripts/mosquitto-runtime-test.mjs`,
  `scripts/home-assistant-runtime-test.mjs`). Cold Docker Core image build and
  persistent-volume runtime validation pass locally with podman (see
  `docs/standalone-release-notes.md`). Physical Tuya/Zigbee hardware,
  Zigbee2MQTT live duplicate-discovery testing, native Windows/macOS service
  installs, release-signature production, and end-to-end release/updater
  validation remain **Partial/Blocked** in this environment. Resource
  simulation results are recorded in `docs/standalone-release-notes.md` (WSL2
  results are I/O-environment specific, not a target).
- Zigbee2MQTT owns discovery for Zigbee devices by default; enabling Core
  export for Zigbee requires disabling/disambiguating Z2M discovery manually.
- Tuya devices without explicit capability profiles expose metadata only
  (unknown DPS are diagnostics, never guessed).
- `cargo audit` reports 0 vulnerabilities and 0 unmaintained warnings; `chrono` was replaced by `time` and `rustls-pemfile` removed from vendored `rumqttc`.
- The latest upstream Home Assistant runtime-test image (2026.12.4, manual integration test only, not deployed by Compose) currently has upstream OS/Python/Go advisory findings reported separately in [stack-modernization.md](stack-modernization.md); repository-built runtime images scan clean.
- Old-broker cleanup on broker URL change is documented manual; pending
  cleanup queue retries on the configured broker (no credentials reused on a
  new endpoint).
- Matter, HomeKit, Google Home, Thread, BLE, Z-Wave, Modbus, OPC UA, full WoT
  export or plugin marketplace are explicitly out of scope.

## Tuya independent Local & Cloud adapters (issue #7 remediation)

Binding policy: Tuya Local and Tuya Cloud are independent optional integrations
(ADR in issue #7). The same physical native ID may exist once in each adapter
with separate opaque canonical device IDs, credentials, sessions, bindings,
state and removal/tombstone lifecycle. Registry mutations, profile mappings and
command routing fail closed (`TUYA_BINDING_CONFLICT`) on mixed or ambiguous
Tuya bindings; existing malformed rows are preserved and operations on them are
rejected until explicitly reconciled. Tuya Local never looks up a Cloud key
implicitly: enrollment requires an explicit key (protected file/stdin/env) or
the explicit `importCloudKey`/`--import-cloud-key` flag after a Cloud inventory
sync; rotation requires an explicit key and probes before persisting.

Persistent Local sessions: one actor/task per enrolled Local device owns a
single TCP socket (bounded request channel, single in-flight request, continuous
frame reader, unsolicited status push events, heartbeat/reconciliation timers,
bounded jittered reconnect with fresh negotiation and session-key zeroization).
Command dispatch, raw DP writes, polling/restore, discovery probing and IR
operations all use this owner; raw DP writes no longer write optimistic state
and acknowledgements never fabricate observed values. Action capabilities mark
`confirmed` only as documented transport/protocol acceptance, not appliance
actuation.

Diagnostics: adapter crates classify typed errors (`TUYA_LAN_UNREACHABLE`,
`TUYA_LAN_TIMEOUT`, `TUYA_HANDSHAKE_FAILED`, `TUYA_AUTH_FAILED`,
`TUYA_PROTOCOL_ERROR`, `TUYA_UNSUPPORTED_VERSION`, `TUYA_LOCAL_KEY_MISSING`,
`TUYA_CLOUD_*`, `TUYA_IR_*`, storage/backpressure/cancelled/unknown-outcome).
Structured logs stored in `core_logs` are bounded/sanitized and correlated by
trace ID; API errors are RFC 9457 with additive `errorCode`, `stage`,
`retryable`; CLI prints actionable diagnostics and exit codes 0/1/2.

Discovery: UDP 6666/6667/7000 are bound concurrently under one absolute
deadline with private interface/subnet selection, ephemeral source-port
acceptance, strict packet/CRC/HMAC/GCM/JSON validation, conflict-preserving
candidates and port diagnostics. Port 7000 uses a 6699 discovery probe; explicit
`--force-scan` probes TCP 6668 only on the authorized bounded CIDR and skips
IPs with active session owners. Discovery results are unverified candidates.

Mapping: Cloud sync fetches and caches device specifications, maps only
documented semantic codes (`switch*`, `brightness`, `temp_current`,
`humidity_value`, `battery_percentage`, confirmed `residual_electricity`,
validated `presence_state` enum) into canonical capabilities and records
unmapped/conflicting diagnostics; user profiles retain precedence. Local
profiles are explicit user mappings (no speculative built-in profiles are
promoted before live verification); numeric scale conversion is supported.
Local IR uses explicit verified profile `wifi_system_dp201_202_v1` and DP
201/202 JSON-string encoding; legacy DP1-13/RF/BLE/Zigbee/cloud IR are
rejected.

Storage migration v3 is additive: `enabled`/connection-health/product/IR
profile columns, Cloud sync/specification cache, IR remotes/codes/operations.
Old `online=0` rows conservatively migrate as disabled (not auto-restarted);
explicit disconnect persists disabled intent while enabled offline devices
restore. IR learn operations have one active per device, bounded deadlines and
best-effort bounded cleanup, transactional code persistence with stable
`irc_*` IDs and projected stateless Action capabilities; startup marks
interrupted operations failed/cleanup-required without replaying them.

HTTP/CLI: legacy Tuya routes and CLI aliases remain; namespaced routes live
under `/api/v1/tuya/local/*`, `/api/v1/tuya/cloud/*` and
`/api/v1/tuya/local/ir/*` with read/control/admin scopes. CLI adds
`tuya local status|diagnostics|discover|connect|disconnect|dps|ir ...` and
`tuya cloud status|configure|sync|devices|diagnostics|command`; Cloud secrets
are accepted only via file/env. Home Assistant publishes stateless Action
capabilities as MQTT Button entities with stable canonical IDs, non-retained
press commands and retained discovery cleanup. Node/Web retain an
adapter-source distinction and explicit import/profile options; a graphical
IR remote/button management screen is not yet implemented (CLI/REST are the
primary IR interface).
