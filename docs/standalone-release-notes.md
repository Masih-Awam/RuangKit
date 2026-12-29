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
| Authenticated Mosquitto integration + ACL | **Blocked/Partial** in this environment | No Mosquitto binary/HA installed; parser/worker lifecycle/topic/ack/retain/dedup/expiry/cleanup and ACL docs + AsyncAPI shipped; run `mosquitto_pub/sub -u/-P` steps from docs against pinned Mosquitto before release |
| MQTT reconnect/LWT/outage/queue/dedup/retained replay/stale | Fixed for deterministic handlers/lifecycle; **Partial** for live broker runtime | Worker unit/contract tests + broker policy/cleanup tests; real broker reconnect soak not run locally |
| Real Home Assistant discovery/state/command round trip | **Blocked/Partial** | Discovery config/state/command/availability/cleanup/duplicate-default tests; no real HA instance locally; validate `docs/integrations/home-assistant.md` on supported HA |
| HA/Core/broker restarts, rename, endpoint, removal, prefix change, Z2M coexistence, two cores | Fixed (deterministic mapping/manifest tests); **Partial** end-to-end | Manifest cleanup + stable IDs/unique IDs tests; real HA lifecycle test pending |
| Same validation/router for REST/MQTT/HA; legacy Web compatibility | Fixed (automated) | Shared `command` router tests; Node 144 tests incl. Rust contract pass |
| Secret redaction/ACL/scopes/legacy security | Fixed (automated) | Auth/API tests, redaction asserts, ACL example, existing security tests |
| Standalone CLI/TUI setup, local persistence docs | Fixed (automated CLI); TUI display implemented | `test/cli/standalone.rs`, TUI dashboard shows coreId/devices/integrations; macOS/Windows native service runtime remains unverified |
| Full regression gates | See checkpoint | `npm run lint`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --all-targets`, `npm run check:lines`, `npm run test:scripts`, `cargo audit` (2 unmaintained warnings, 0 vulnerabilities) |
| Resource/performance simulation | **Partial** | Queue/payload/cache bounds tested; no sustained CPU/RSS/latency benchmark measured on real multi-device broker/hardware |
