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
| Authenticated Mosquitto integration + ACL | Fixed (real runtime test run locally with pinned Mosquitto 2.0.22 container; the manually dispatched CI/release checks run the same script) | `npm run test:mosquitto` (`scripts/mosquitto-runtime-test.mjs`) verified authenticated broker + ACL users, retained info/state, local state -> northbound state, northbound set -> local command -> confirmed ack, retained replay rejection on reconnect, expired request, unauthorized/cross-core rejection, removal retained cleanup, graceful SIGTERM offline; also parser/worker unit tests |
| MQTT reconnect/LWT/outage/queue/dedup/retained replay/stale | Fixed (deterministic + real Mosquitto runtime replay/cleanup/offline; sustained outage soak **Partial**) | Worker unit/contract tests + real Mosquitto runtime test (reconnect via integration restart, retained replay rejection, removal cleanup, offline LWT/shutdown) |
| Real Home Assistant discovery/state/command round trip | Fixed (real runtime test run locally with pinned Home Assistant 2026.12.4 + Mosquitto 2.0.22 containers; manual-dispatch runtime workflow added) | `npm run test:homeassistant` verified discovery -> HA light entity, 80% <-> brightness 204, HA service call -> Core -> local command (HA 128 <-> 50%), confirmed state round trip, disable cleanup removing entity; plus deterministic unit/contract tests |
| HA/Core/broker restarts, rename, endpoint, removal, prefix change, Z2M coexistence, two cores | Fixed (deterministic mapping/manifest/rename tests + real HA discovery disable removal); **Partial** for full restart matrix | Manifest cleanup + stable IDs/unique IDs tests; real HA discovery disable removal verified; full HA/broker restart matrix and Z2M duplicate live test still to run with real Z2M |
| Same validation/router for REST/MQTT/HA; legacy Web compatibility | Fixed (automated) | Shared `command` router tests; Node 144 tests incl. Rust contract pass |
| Secret redaction/ACL/scopes/legacy security | Fixed (automated) | Auth/API tests, redaction asserts, ACL example, existing security tests |
| Standalone CLI/TUI setup, local persistence docs | Fixed (automated CLI); TUI display implemented | `test/cli/standalone.rs`, TUI dashboard shows coreId/devices/integrations; macOS/Windows native service runtime remains unverified |
| Full regression gates | See checkpoint | `npm run lint`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --all-targets`, `npm run check:lines`, `npm run test:scripts`, `cargo audit` (2 unmaintained warnings, 0 vulnerabilities) |
| Resource/performance simulation | Fixed (measured representative simulation; environment caveated) | `npm run test:resource-sim` on WSL2 (shared with a concurrent Windows VM causing severe disk/IO stalls): 5 generic MQTT devices x 3 capabilities, 35 telemetry publishes, broker outage/reconnect detected (+10.35s under stalled disk), REST 21 samples p50 5ms / p95 3738ms / max 14285ms, Core RSS ~26.1 MB (+284 KB), CPU 0.15s (0.5% of one core), state recovered after outage. Queue/payload limits remain bounded (64 KiB command / 1 MiB batch / 512-event broadcast / 256 telemetry queue). Values are environment-specific, not a performance target; rerun on dedicated hardware for release benchmarking |

## Issue #3 beta validation (2026-12-30)

Environment used unless noted: Linux 6.18.58.1-microsoft-standard-WSL2 x86_64
(CachyOS), non-root uid 1000, Rust 1.101.0, Node v26.15.1, podman 6.2.1,
OpenSSL 4.1.1, systemd user session running. No physical Tuya/Zigbee hardware,
no Windows/macOS host, no PowerShell, no `rustup`/`cross`/`dpkg-deb`, and no
access to read the `CORE_SIGNING_KEY` secret value were available locally.

### Agent-friendly Core and CLI fixes

- Added [`ruangkit-core/AGENTS.md`](../ruangkit-core/AGENTS.md) with verified
  setup, authentication, scopes, discovery, capability inspection, control,
  command verification, JSON/stdout conventions, exit codes, integrations,
  identity, and troubleshooting.
- Standalone CLI commands (`devices`, `integration`, `tokens`, `identity`) now
  accept `--env PATH`, reject unknown/duplicate flags and malformed IDs before
  network access, validate device/capability/request/endpoint/command/token
  identifiers, and emit pure JSON on stdout (save notices go to stderr).
- Exit codes: `0` success, `1` runtime/HTTP/file failure, `2` invalid usage.
- Added read-only/verification wrappers over existing REST endpoints:
  `devices adapters`, `devices capabilities`, and
  `devices command-status <cmdId>`.
- `tokens create` now creates the mode-`0600` output file before issuing the
  token, so an existing/unwritable path leaves no orphan token in SQLite and
  never overwrites the existing secret file (verified live: 3 tokens before and
  after a duplicate-path failure).
- `env list`/`env get` now classify `CORE_READ_TOKEN`, `CORE_CONTROL_TOKEN`,
  `NORTHBOUND_MQTT_PASSWORD`, and the other documented optional secrets as
  masked values.
- Native/installer data directories are created `0700`; Docker's image data
  directory is created `0700` before volume mount; SQLite and sidecars remain
  `0600`.
- `install.sh`/`install.ps1` now accept OpenSSL 3 or newer (validated with
  OpenSSL 4.1.1; previously rejected OpenSSL 4).
- Test fixture broker/API passwords in runtime scripts and the Rust northbound
  test are generated at runtime/constructed instead of hardcoded literals.

Final local gates: `npm run lint`, `npm run check:lines` (0 violations),
`npm run test:scripts` (5/5), `npm test` (55 files / 144 tests),
`cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and
`cargo test --all-targets` (101 library + 11 binary + 2 contract tests) all
passed. Added CLI/service tests cover strict argument parsing, typed usage
errors, secret-file permissions, token collision cleanup, install
data-directory permissions, and service env-path/working-directory resolution.
Live smoke verification against a temporary standalone Core covered capabilities,
adapters, device registration/list/get/state, scoped token creation with `0600`
output, read/control/admin scope behavior (`401`/`403`/`404`/`422`/`503`),
OpenAPI 3.1.0 (35 paths, `BearerAuth`), error `problem+json` + `traceparent`,
and exit codes `0`/`1`/`2`.

### Release signing and installers

- Installer verification logic was exercised end-to-end with a local HTTPS
  fixture and patched URL allowlist (temporary copy only): valid Ed25519
  signature + matching SHA-256 installed the binary; tampered signature,
  tampered binary checksum, and a foreign-key signature against the repository's
  pinned key were all rejected before installation. The positive fixture used an
  ephemeral test key; the negative pinned-key case left the repository pin
  unchanged.
- Linux native installer from a clean temporary `HOME` as non-root uid 1000:
  `install.sh --build-from-source --no-tui` exited 0, installed the binary to
  `~/.local/bin`, created `ruangkit-core`, `data` at mode `0700` and `.env`,
  SQLite at `0600`, and printed no token material. Re-running the installer
  preserved `coreId`, `RUANGKIT_SECRET_KEY`, the SQLite file/rows, and an issued
  scoped token; a failed upgrade with `--cloud-mqtt mqtt://insecure` exited 1
  and preserved `coreId`/secrets; invalid flags, missing values, `--asset-url`,
  and `--build-from-source` without `Cargo.toml` exited 1 with clear errors.
- Linux systemd user service lifecycle validated: fixed relative `.env` paths
  to resolve to absolute paths and added `WorkingDirectory` to the generated
  unit so relative DB paths resolve predictably; `service
  install/status/restart/stop/start/uninstall` succeeded, ran as uid 1000, kept
  the same `coreId` across restarts, answered `/health`, and removed the unit on
  uninstall.
- The repository secret `CORE_SIGNING_KEY` is write-only from tooling. Added
  `.github/workflows/signing-key-check.yml`, a non-publishing check that derives
  only the public key from the secret and compares it to the pinned
  `install.sh`/`install.ps1` values without printing either key. GitHub Actions
  run `52724789610` (`verify-pinned-signing-key`) **passed** on `dev` HEAD
  `6277afd`, confirming the repository secret matches both pinned installer
  public keys.
- Not yet validated: a real release tag / publishing workflow run, production
  signed artifacts, installed-binary updater upgrade/rejection, and native
  Windows/macOS installer lifecycle (including `install.ps1`). These require
  maintainer approval to publish/tag and platforms unavailable in the local
  environment.

### Docker and Compose

- Cold build `podman build --no-cache --format docker --target runtime
  -t ruangkit-core:final .` from the final working tree succeeded (Rust release
  compile ~9m; pinned builder/distroless digests). Image config:
  `User=65532:65532`, entrypoint `/app/ruangkit-core`, Docker healthcheck
  `CMD ["/app/ruangkit-core","healthcheck"]`, `CORE_BIND_HOST=0.0.0.0`,
  `CORE_DB_PATH=/app/data/ruangkit-core.db`, `RUANGKIT_ENV_PATH=/app/data/.env`.
- Container runtime with a named volume: `/health` and in-container
  `healthcheck` succeeded; `.env`, SQLite DB, `-wal` and `-shm` were `0600`
  (sidecars present while running, checkpointed on clean stop); graceful stop
  exit code `0`; remove + recreate with the same volume preserved `coreId` and
  registered device/state and reused `.env`/secret key. In rootless podman the
  empty named-volume mount root was `0755` (files remained `0600`).
- Documented Compose stack ran via Docker Compose v5.8.1 over the Podman API
  (`docker-compose --env-file ... up -d --no-build mosquitto ruangkit-core`):
  Mosquitto has no published host port; anonymous and wrong-password clients
  were refused; correct credentials published/subscribed; Core health and
  bearer auth (`401` unauthenticated, `200` authenticated) passed; local MQTT
  reached `connected`; Core stop/remove/recreate preserved `coreId`/device;
  broker restart reconnected to `connected` within ~2s; graceful Core stop exit
  `0`. The optional `zigbee2mqtt` service was not started locally (requires a
  USB Zigbee coordinator/hardware).

### Runtime integrations and audits

- `npm run test:mosquitto` with pinned Mosquitto 2.0.22 image and randomized
  credentials: PASS (auth/ACL, retained state/availability, command/ack
  correlation, replay/expiry/cross-core rejection, removal cleanup, SIGTERM
  offline exit 0).
- `npm run test:homeassistant` with Home Assistant 2026.12.4 + Mosquitto
  2.0.22 images and randomized credentials: PASS (discovery entity, 80% ->
  brightness 204, HA 128 -> confirmed 50%, disable cleanup).
- `npm run test:resource-sim` (WSL2, podman, Mosquitto 2.0.22): PASS — 5
  devices, 45 state messages, 25.62s duration, outage detection 5904 ms,
  reconnect observed, 88 REST samples p50 4 ms / p95 205 ms / p99 6044 ms /
  max 6044 ms, Core RSS 26,864 KB (+424 KB), CPU 0.44 s (1.7% of one core),
  state recovered after outage. Still environment-specific (shared WSL2 host),
  not a reference-hardware baseline.
- `cargo audit`: 0 vulnerabilities; 2 unmaintained warnings (`chrono`
  RUSTSEC-2026-0543, `rustls-pemfile` RUSTSEC-2025-0134; no fixed upgrades).
- `npm audit --omit=dev`: 0 vulnerabilities.

### GitHub Actions / PR checks (HEAD `6277afd`)

- CI run `52724798548` (`verify`, push `dev`): **SUCCESS** — `npm ci`, lint,
  line check (0 violations), 5/5 script tests, 55 files / 144 tests, real
  Mosquitto runtime integration, Rust fmt/clippy, 101 library + 11 binary + 2
  contract tests.
- Runtime Integration run `52724789450` (`home-assistant`): **SUCCESS** — real
  Home Assistant 2026.12.4 + Mosquitto 2.0.22 with the updated randomized
  credential scripts.
- Verify Core signing key pin run `52724789610`: **SUCCESS**.
- Pull request #4 `verify` check run `52724789436`: **PASS**.
- GitGuardian external PR check remains **FAIL** because it scans all 75 PR
  commits and the earlier commits `a9dcb48`/`a030ee0` contained test-only
  fixture passwords (`pass-one` in a Rust test and `ha-pass` in a runtime test
  script). Current HEAD no longer contains these literals and runtime scripts
  generate random credentials; no real credential was exposed. Rewriting
  history/force-pushing is disallowed by repository policy, so maintainer
  dismissal/resolution of the test-fixture findings is required.

### Manual workflow policy and known warnings

- Per maintainer update `ab2e5fc`, CI, Runtime Integration, Verify Core signing
  key pin, and the Core release workflow are `workflow_dispatch` only; no
  automatic push, PR, tag, or scheduled triggers remain. The release workflow
  keeps its explicit `release_tag` input and all signing/security gates. No
  release tag, workflow run, or publish was performed after this policy change.
- Remaining local warnings are genuine upstream/unfixable items, not
  suppressed: the vendored `rumqttc` crate emits two `rustls` deprecation
  warnings (`ClientConfig::builder`), `cargo audit` reports two unmaintained
  crates (`chrono` RUSTSEC-2026-0543, `rustls-pemfile` RUSTSEC-2025-0134) with no
  fixed upgrade, and GitHub Dependabot has four stale Go-module alerts for the
  removed legacy Go Core on `main` (no Go files/manifests remain on `dev`).
  Frontend duplicate-key warning in the HardwareHub test fixture was fixed.

### Remaining beta limitations / open issue #3 items

- Release signing production workflow/tag, published signed artifacts, and
  real-installed updater upgrade/rejection verification (the secret pin match
  is now confirmed by run `52724789610`; producing/publishing signed artifacts
  requires maintainer approval to tag/release).
- Native Windows and macOS installer lifecycle/upgrade/uninstall validation.
- Physical Tuya and Zigbee/Zigbee2MQTT device matrix and live duplicate
  discovery coexistence (only basic physical IR functionality is maintainer
  accepted).
- Remaining full Core/broker/Home Assistant restart-order permutations,
  broker-unreachable-at-boot and broker-URL-change cleanup validation.
- Reference-hardware performance baseline against explicit thresholds.


## Issue #20 full-stack modernization (2026-12-31)

The version, warning and runtime-image notes above are historical snapshots from
issues #2/#3. Issue #20 updated the stack to Node 26.15.1 / Express 5.3.0 /
TypeScript 7.1.2 / Vite 8.4.6 / React 19.3.1 / Tailwind 4.3.5, Rust 1.101.0
(Axum 0.8.9, reqwest 0.13.6, utoipa 6.0.0, RustCrypto 2026 releases), static
musl Core on Distroless `static-debian13`, Mosquitto 2.1.4, Zigbee2MQTT 2.14.4
and pinned current GitHub Actions on Ubuntu 26.04/macOS 26/Windows 2025.
`chrono` and `rustls-pemfile` (and the stale vendored `Cargo.lock`) were
removed. `cargo audit` is now 0 vulnerabilities / 0 warnings; `npm audit` is 0
vulnerabilities; shipped Core, Mosquitto and Zigbee2MQTT images have 0 Trivy
findings; Mosquitto 2.1.4 + Home Assistant 2026.12.4 runtime tests and
resource simulation pass locally. Remaining upstream/test-image limitations
(including Home Assistant image advisory findings and the non-shipped builder
stage) and exact commands are recorded in
[docs/stack-modernization.md](stack-modernization.md).
