# Issue #2 Migration, Rollback & Verification Notes

## Additive migration

- Opening an existing local SQLite database applies `schema_migrations` and
  creates canonical tables (`core_identity`, `devices`, `device_bindings`,
  `device_capabilities`, `capability_mappings`, `device_profiles`,
  `command_journal`, `api_tokens`, `integration_config`,
  `generic_mqtt_devices`, `ha_discovery_manifest`, `mqtt_pending_cleanup`) and
  adds `zigbee_devices.exposes_json` in one transaction. Legacy tables/rows are
  untouched; existing local SQLite files continue working. First startup
  backfills legacy Tuya/Zigbee records into the canonical registry with stable
  IDs and no destructive replacement.
- `coreId` is generated once and stored in `core_identity`; backups preserve
  it. A clone restored beside the original must either stop the original or run
  `ruangkit-core identity regenerate --confirm`, then clean old broker retained
  topics manually.
- New endpoints and worker integrations are additive; legacy `/api/v1/*` and
  `ruangkit/v1/cores/{coreKey}/*` contracts are unchanged for Web.

## Rollback

- Stop the Core service; back up the database and `RUANGKIT_SECRET_KEY`.
- Previous binaries can open the same SQLite file: new tables/columns are
  additive and ignored by older code. No destructive migration is required.
- If an older binary is restored, remove new `.env` entries if undesired and
  do not start two versions against the same SQLite file/volume.

## Verification matrix (issue #2 definition of done)

| Area | Status | Evidence / gaps |
|---|---|---|
| Clean standalone startup without Web/cloud/GCS/account, REST-only | Fixed (automated) | `build_state`/`router` tests, API integration tests, CLI standalone test; failure of optional adapter restore does not abort startup |
| Existing DB migration, idempotence, restart, identity stability | Fixed (automated) | `test/persistence.rs` legacy fixture + reopen tests; `test/registry.rs` identity/backfill/reopen |
| Adapter mapping (Tuya Local/Cloud, Zigbee2MQTT, generic MQTT) | Fixed for deterministic protocol fixtures; **Partial** for real hardware | Registry/command/API tests; explicit profile mappings; no physical Tuya/Zigbee hardware available |
| Universal REST scopes, pagination, command lifecycle/errors/idempotency/OpenAPI | Fixed (automated) | `test/api.rs`, `test/api/openapi.rs`, `test/command.rs` |
| Authenticated Mosquitto integration + ACL | Fixed (real runtime test run locally with pinned Mosquitto 2.0.22 container; CI installs Mosquitto and runs same script) | `npm run test:mosquitto` (`scripts/mosquitto-runtime-test.mjs`) verified authenticated broker + ACL users, retained info/state, local state -> northbound state, northbound set -> local command -> confirmed ack, retained replay rejection on reconnect, expired request, unauthorized/cross-core rejection, removal retained cleanup, graceful SIGTERM offline; also parser/worker unit tests |
| MQTT reconnect/LWT/outage/queue/dedup/retained replay/stale | Fixed (deterministic + real Mosquitto runtime replay/cleanup/offline; sustained outage soak **Partial**) | Worker unit/contract tests + real Mosquitto runtime test (reconnect via integration restart, retained replay rejection, removal cleanup, offline LWT/shutdown) |
| Real Home Assistant discovery/state/command round trip | Fixed (real runtime test run locally with pinned Home Assistant 2026.12.4 + Mosquitto 2.0.22 containers; automated workflow added) | `npm run test:homeassistant` verified discovery -> HA light entity, 80% <-> brightness 204, HA service call -> Core -> local command (HA 128 <-> 50%), confirmed state round trip, disable cleanup removing entity; plus deterministic unit/contract tests |
| HA/Core/broker restarts, rename, endpoint, removal, prefix change, Z2M coexistence, two cores | Fixed (deterministic mapping/manifest/rename tests + real HA discovery disable removal); **Partial** for full restart matrix | Manifest cleanup + stable IDs/unique IDs tests; real HA discovery disable removal verified; full HA/broker restart matrix and Z2M duplicate live test still to run with real Z2M |
| Same validation/router for REST/MQTT/HA; legacy Web compatibility | Fixed (automated) | Shared `command` router tests; Node 144 tests incl. Rust contract pass |
| Secret redaction/ACL/scopes/legacy security | Fixed (automated) | Auth/API tests, redaction asserts, ACL example, existing security tests |
| Standalone CLI/TUI setup, local persistence docs | Fixed (automated CLI); TUI display implemented | `test/cli/standalone.rs`, TUI dashboard shows coreId/devices/integrations; macOS/Windows native service runtime remains unverified |
| Full regression gates | See checkpoint | `npm run lint`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --all-targets`, `npm run check:lines`, `npm run test:scripts`, `cargo audit` (2 unmaintained warnings, 0 vulnerabilities) |
| Resource/performance simulation | Fixed (measured representative simulation; environment caveated) | `npm run test:resource-sim` on WSL2 (shared with a concurrent Windows VM causing severe disk/IO stalls): 5 generic MQTT devices x 3 capabilities, 35 telemetry publishes, broker outage/reconnect detected (+10.35s under stalled disk), REST 21 samples p50 5ms / p95 3738ms / max 14285ms, Core RSS ~26.1 MB (+284 KB), CPU 0.15s (0.5% of one core), state recovered after outage. Queue/payload limits remain bounded (64 KiB command / 1 MiB batch / 512-event broadcast / 256 telemetry queue). Values are environment-specific, not a performance target; rerun on dedicated hardware for release benchmarking |
