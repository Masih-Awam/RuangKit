# Modular architecture (issue #5)

RuangKit keeps three product boundaries: Web UI, Node Cloud/Server, and the
Rust Edge Core. The repository is a modular monorepo with real Cargo crates,
npm workspace packages, named Vitest projects and TypeScript project
references. There is no service split, no independent per-feature database and
no runtime plugin loading.

This document is the maintained ownership, dependency and verification guide
for the refactor.

## 1. Starting point

Baseline: `dev` at `6bb94794b3e17292cbfef16dccd4161fbf1bfe4d` (clean).
Local environment: Linux 6.18.58.1 (WSL2), x86_64, 4 CPU, 7.8 GiB RAM; rustc/cargo
1.101.0, Node v26.15.1, npm 12.2.3. Remote verification host (`ssh sandbox`):
Linux 6.18.60, x86_64, 4 CPU, 7.8 GiB RAM, 20 GiB disk; rustc/cargo 1.99.0,
Node v22.23.5, npm 10.9.9. `rsync` and `cargo-audit` are not installed on the
remote host; snapshots were transferred as checksum-verified `tar.gz` streams
over SSH and a temporary copy of the local `cargo-audit` 0.23.0 binary was used
without modifying the remote toolchain or system.

Baseline verification: `npm test` 55 files / 144 tests; coverage 94.6% stmts,
93.11% branch, 95.99% funcs, 95.92% lines; Rust `cargo test --all-targets` 119
tests (104 lib, 13 binary CLI, 2 MQTT contract); Cargo metadata resolved 411
nodes; Vite produced one 429.18 kB JS chunk. The command parser, routes,
OpenAPI/AsyncAPI contracts, SQLite schema and MQTT/HA/Tuya behavior were the
compatibility baseline.

## 2. Rust Cargo workspace (`ruangkit-core/`)

The existing root package remains `ruangkit-core` (library `ruangkit_core`,
binary `ruangkit-core`, version 1.3.0, root `Cargo.lock` and shared target
directory). Workspace members live under `crates/`; `vendor/rumqttc` is
excluded from members and remains the `[patch.crates-io]` source. Shared
dependency versions are declared in `[workspace.dependencies]`; members opt in
only to what they use. Resolver is `2`, edition remains `2021`.

| Crate | Responsibility | Allowed first-party deps | Public surface | Tests |
| --- | --- | --- | --- | --- |
| `rk-domain` | Canonical device/command model, validation, identity, topic and command policy; optional `schema` feature adds `utoipa` derives | none | `rk_domain::*` (`domain` module) | 4 |
| `rk-security` | Core key generation, token constant-time comparison, hashing | none | `rk_security::*` | 1 |
| `rk-storage` | SQLite schema/migrations, registry, command journal, scoped tokens, legacy sync, encrypted secret store; uses `rk-adapter-zigbee` for pure exposes translation | `rk-domain`, `rk-security`, `rk-adapter-zigbee` | `rk_storage::{registry,persistence,secret_store}` | 17 |
| `rk-adapter-tuya-local` | Tuya LAN framing, v3.3/3.4/3.5 crypto/session, bounded private-IP TCP exchange and local-key decoding | none | `rk_adapter_tuya_local::{tuya,tuya_local}` | 19 |
| `rk-adapter-tuya-cloud` | Region-allowlisted signed Tuya OpenAPI v2 HTTP client | none | `rk_adapter_tuya_cloud::*` | 5 |
| `rk-adapter-zigbee` | Pure Zigbee2MQTT `exposes` → canonical capability translation | `rk-domain` | `rk_adapter_zigbee::derive_zigbee_capabilities` | 2 |
| `rk-mqtt` | Broker URL/TLS validation, rumqttc client setup, Cloud MQTT envelopes/telemetry coalescing and publish helpers | none | `rk_mqtt::*` | 17 |
| `rk-integration-ha` | Pure Home Assistant MQTT Discovery/state/command translation | `rk-domain` | `rk_integration_ha::*` | 6 |
| `rk-application` | Canonical command router against application-owned repository, adapter-dispatch and event ports; idempotency, per-device locks, timeouts | `rk-domain` | `rk_application::{CommandService,CommandRepository,CommandDispatcher,CommandEvents,CommandLocks,...}` | 3 |
| `rk-integration-northbound` | Northbound MQTT/HA config, topics, inbound set handling and worker using an injected `NorthboundHost` port | `rk-domain`, `rk-storage`, `rk-mqtt`, `rk-integration-ha`, `rk-application` | `rk_integration_northbound::*` | 6 |
| `ruangkit-core` (root) | Composition root/binary, compatibility re-exports, `AppState` runtime wiring, REST API, CLI/TUI/router/updater/service maintenance modules | all workspace crates | `ruangkit_core::{api,cli,config,envfile,service,updater,runtime,...}` | 27 lib + 13 CLI + 2 contract |

Prohibited edges enforced by `scripts/check-boundaries.mjs`: cycles; unknown
crate edges; domain/security/storage/adapters importing HTTP server, CLI/TUI or
unrelated adapters (for example Tuya Local cannot import Tuya Cloud, SQLite,
Axum, rumqttc, CLI or HA; HA cannot import storage or Tuya; application cannot
import storage/adapters/HTTP/CLI/TUI; northbound cannot import Axum/TUI/CLI).
The focused dependency trees exclude those forbidden packages (verified with
`cargo tree -p <crate> -e normal,build`: Tuya Local 70 nodes, Tuya Cloud 147,
Zigbee 29, HA 29, Domain 27, Security 32, Application 43, Storage 79, MQTT 183,
Northbound 232; root tree 395, workspace metadata 421).

### Runtime services and deviations

- Command routing now lives in `rk-application`; concrete storage, adapter
  dispatch and event ports are implemented in the root runtime
  (`src/runtime/command.rs`) and wired to `AppState`. The compatibility
  function `ruangkit_core::command::submit_command` delegates to that service.
- Optional session lifecycle (`start_local_telemetry`, `start_tuya_session`,
  `restore_saved_sessions`) moved from API handlers to
  `src/runtime/sessions.rs`; adapter configuration lookup/decryption/publish
  helpers moved to `src/runtime/adapters.rs`. Cloud broker configuration remains
  in the API integration handler and is injected into session restore as a
  callback from the composition root, avoiding a runtime→API import.
- Northbound worker consumes `NorthboundHost`; `AppState` implements it in
  `src/runtime/northbound_host.rs`. Session restoration and degraded optional
  integration behaviour are preserved.
- The root package retains REST/CLI/TUI/updater/service delivery modules rather
  than creating one crate per delivery surface. Protocol/domain crates never
  depend on the root, so focused member checks do not build those capabilities.
- `AppState` still aggregates root runtime handles for the delivery modules in
  the root package (lower crates use narrow ports instead). Splitting every
  delivery handler onto independently typed handles remains a follow-up
  hardening item; it does not leak into feature crates or their dependency trees.
- Zigbee pure translation is a standalone crate; the SQLite registry remains
  the owner of persisted device bindings/metrics. Generic MQTT state mapping
  remains in storage/root runtime services and has no standalone crate yet.

## 3. npm workspaces and TypeScript projects

Root `package.json` is private workspace orchestration over
`packages/contracts`, `apps/web` and `apps/server`; `package-lock.json` is the
single canonical lock. `bun.lock` was removed after auditing the repository:
there are no Bun scripts, docs or CI references, and CI uses `npm ci`.

| Package | Responsibility | Direct runtime dependencies | Dev/tooling dependencies |
| --- | --- | --- | --- |
| `@ruangkit/contracts` (`packages/contracts`) | Neutral wire types, problem/trace/WS helpers and standards; no DOM/Node/frontend runtime imports | none | typescript, vitest |
| `@ruangkit/web` (`apps/web`) | React/Vite app: `src/app` shell/session composition, `src/features/*`, `src/shared/*` | `@ruangkit/contracts`, react, react-dom, lucide-react | vite, plugin-react, tailwind, testing-library, jsdom, typescript, vitest |
| `@ruangkit/server` (`apps/server`) | Express server: `src/features/*` vertical slices, `src/domain`, `src/infrastructure`, thin `src/server.ts` | `@ruangkit/contracts`, express, helmet, dotenv, mqtt, ws, undici, google-auth-library, vite (dev middleware) | tsx, typescript, vitest, @types/* |

Unused baseline dependencies (`@google/genai`, `motion`, `autoprefixer`,
`esbuild`, `@testing-library/user-event`) were removed after source/import
audit. Every external import is checked against the owning package manifest.

TypeScript layout: `tsconfig.base.json` holds shared strict/ES2022 settings;
`packages/contracts/tsconfig.json` is a composite library emitting JS +
declarations into `dist/` with relative `.ts` import rewrite; web and server
production projects are composite declaration-only configs under `.tsbuild/`;
each has a separate `tsconfig.test.json` type-checking tests without emitting
them into production bundles. Root `tsconfig.json` references the three
production projects. `packages/contracts` exports only its public root (`.`),
and web/server consume `@ruangkit/contracts` through package exports rather than
root path aliases. `npm run build:contracts` is the prerequisite for TS project
commands; changes to contracts invalidate consumers through project references
and package export consumption.

### Web architecture

`apps/web/src/app` owns shell composition (`App.tsx`, navigation controls,
`useRuangKitStore.ts`, selectors/session wiring). Feature slices under
`apps/web/src/features/<feature>` own views, modals, hooks and command action
hooks for auth, dashboard, devices, automations, hardware, energy, activity,
profile/settings, presentation (rooms/widgets) and overlays. Shared UI
primitives, transport/auth clients, utilities, navigation type and toast
messages live under `apps/web/src/shared`. One session hook still owns the single
token/WebSocket/toast lifecycle; feature action hooks own their command
payloads and pure selectors live in `shared/session/selectors.ts`.
Views and modals are declared at module scope with `React.lazy` and rendered
inside `Suspense`, preserving existing interaction/tests. The production build
now emits lazy chunks for every view/modal (initial JS 271.40 kB vs baseline
429.18 kB, with separate chunks for DashboardView, HardwareHubView, modals,
etc.).

### Server architecture

`apps/server/src/server.ts` is a thin composition/middleware entrypoint;
feature route modules own HTTP registration:
`features/auth/authRoutes.ts`, `features/integrations/*`, `features/core/coreRoutes.ts`,
`features/installer/installerRoutes.ts`, `app/systemRoutes.ts` and shared
`app/http.ts`. Use-case command modules live in their vertical feature folders
(devices, automations, presentation, integrations, core, settings, workspace,
telemetry); auth lives in `features/auth`. `WorkspaceUseCases` now composes
`WorkspaceRuntimeUseCases` rather than extending it; the runtime class exposes
the shared workspace mutation queue/state and forwards the public bridge API.
Shared infrastructure (SQLite, repositories, realtime gateway, core registry,
MQTT/cloud clients, secret store, OpenAPI generation) remains in
`infrastructure/`.

## 4. Focused commands and tooling

Root commands:

```bash
npm ci
npm run lint                     # contracts build + all production/test TS projects
npm run lint:web
npm run lint:server
npm run build                    # contracts + web + server validation
npm run build:web
npm run build:server
npm test                         # aggregate: contracts + web + server unit + integration
npm run test:web                 # Vitest web project only
npm run test:server              # Vitest backend unit project only
npm run test:contracts           # Vitest neutral contracts project only
npm run test:integration         # Node ↔ Rust binary contract (builds/finds Core once)
npm run test:coverage
npm run check:lines
npm run check:boundaries
npm run test:scripts
npm run test:mosquitto
npm run test:homeassistant
npm run test:resource-sim
npm run affected -- --local --dry-run
npm run affected -- --base <ref> --head <ref> --dry-run   # add --run to execute
```

Rust commands from `ruangkit-core/`:

```bash
cargo fmt --all --check
cargo check --locked --workspace --all-targets
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
cargo build --locked --release -p ruangkit-core --bin ruangkit-core
cargo audit
# focused examples
cargo test --locked -p rk-adapter-tuya-local --all-targets
cargo check --locked -p rk-adapter-tuya-local --all-targets
cargo clippy --locked -p rk-adapter-tuya-local --all-targets -- -D warnings
cargo tree --locked -p rk-adapter-tuya-local -e normal,build
```

- `RustCoreContract.test.ts` no longer runs `cargo build`. It requires
  `RUANGKIT_CORE_BIN`, verifies the file exists, is no older than first-party
  Rust sources/`Cargo.lock`, and reports the expected `ruangkit-core v1.3.0`
  version before spawning; missing/stale/incompatible binaries fail clearly.
  Aggregate `npm test` and `test:integration` build at most one Core binary
  through `scripts/run-tests.mjs`, while `test:web`, `test:server` and
  `test:contracts` never invoke Cargo.
- `scripts/check-boundaries.mjs` reads Cargo metadata plus TypeScript/TSX
  import/export/dynamic-import/type-import specifiers using the installed
  TypeScript scanner, checks package manifests, cycles, feature isolation,
  contract neutrality and allowed Cargo edges, and has negative fixtures in
  `scripts/test/check-boundaries.test.mjs`.
- `scripts/affected.mjs` maps changed paths through Cargo metadata, npm package
  boundaries and the TS import graph, computes reverse transitive dependents +
  prerequisites, prints selected/skipped tasks with reasons, and conservatively
  selects full verification for root configs/lockfiles/unknown paths/renames.
  Unit tests cover dashboard/auth/contracts/domain/Tuya/docs/config/local-git
  and invalid-ref scenarios; `--run` is the explicit execution mode.
- `scripts/check-line-limit.mjs` now excludes generated `.tsbuild/` caches too,
  so the check behaves identically with or without a `.git` checkout (remote
  snapshots).
- Dockerfile copies `Cargo.toml`/`Cargo.lock`, `crates/`, `src/`, vendor patch
  and the explicit contract target directory; final runtime remains binary-only
  on the pinned distroless image. Installer source bundle filtering now includes
  legitimate Rust `secret_store.rs` source while continuing to exclude actual
  credential/key/DB files; the bundled workspace builds successfully with
  `cargo check --locked --offline --bin ruangkit-core`.
- All workflows remain `workflow_dispatch` only. CI/release/runtime workflows
  were updated to workspace Cargo flags and boundary checks; no remote workflow
  was dispatched, no tag/release was created.

## 5. Compatibility invariants

Preserved: REST route paths/methods, bearer scopes and error problem JSON,
OpenAPI/AsyncAPI fixtures, WS envelopes/actions, SQLite schema/migrations/WAL
and file permissions, encrypted secret format, command idempotency/journal,
MQTT/HA topic and validation rules, Tuya LAN v3.3/v3.4/v3.5 + Cloud security,
Zigbee duplicate defaults, installer artifact naming/version/signing inputs,
Core CLI commands/help/JSON/exit codes, and same-origin web serving. No new
mandatory configuration was introduced.

## 6. Verification and benchmarks

### Remote verification workflow

Source remains local and authoritative. Sync command used (excludes `.git`,
dependencies, build outputs, generated bundles, `.env`, local databases/logs):

```bash
tar -czf /tmp/rk-sync.tgz --exclude='./.git' --exclude='./node_modules' \
  --exclude='./apps/*/node_modules' --exclude='./packages/*/node_modules' \
  --exclude='./ruangkit-core/target' --exclude='./dist' --exclude='./apps/web/dist' \
  --exclude='./apps/web/.tsbuild' --exclude='./apps/server/.tsbuild' \
  --exclude='./packages/contracts/dist' --exclude='./packages/contracts/.tsbuild' \
  --exclude='./coverage' --exclude='./ruangkit-core/.env' \
  --exclude='./ruangkit-core/data' --exclude='./data' --exclude='./.env' \
  --exclude='./ruangkit-core/.cargo' --exclude='*.db' --exclude='*.db-shm' \
  --exclude='*.db-wal' --exclude='*.log' .
sha256sum /tmp/rk-sync.tgz
ssh sandbox 'cat > /tmp/rk-sync.tgz' < /tmp/rk-sync.tgz
ssh sandbox 'sha256sum /tmp/rk-sync.tgz && mkdir -p ~/rk-issue5 && tar -xzf /tmp/rk-sync.tgz -C ~/rk-issue5 && rm -f /tmp/rk-sync.tgz'
ssh sandbox 'cd ~/rk-issue5 && npm ci --ignore-scripts && npm run lint && npm test ...'
```

Remote dependencies/caches (`~/rk-issue5/node_modules`, `ruangkit-core/target`)
are retained between syncs; no remote service was deployed and no system package
was installed. Temporary `cargo-audit` 0.23.0 was copied to `/tmp` and removed.
On the remote snapshot `npm ci` added 272 packages; Node 22.23.5 ran all JS
projects; Rust 1.99.0 compiled and tested the workspace (compatibility verified).

### Remote benchmark table (same remote host for baseline and final)

Samples are wall seconds; peak RSS is Python `resource` child maxrss (KB).
Cold Cargo builds used disposable target directories outside `/tmp` (remote
`/tmp` is a 985 MiB tmpfs); warm measurements reused existing targets.

| Scenario | Baseline (remote) | Final (remote) | Notes |
| --- | --- | --- | --- |
| Warm `npm run build` (Vite) | 0.613 / 0.504 / 0.535 s; median 0.535 s | `build:web` 0.688 / 0.629 / 0.673 s; median 0.673 s; full `npm run build` (contracts+web+server) 1.062/0.987/1.059 median 1.059 s | Final build also validates server + contracts and emits lazy chunks; initial JS 271.40 kB vs 429.18 kB |
| Focused web tests | N/A (single shared suite) | 9.907 / 9.266 / 9.646 s; median 9.646 s; RSS ~189 MB | `npm run test:web`, 27 files / 63 tests; no Cargo or server build |
| Focused server unit tests | N/A | 6.930 / 7.016 / 6.940 s; median 6.940 s; RSS ~289 MB | `npm run test:server`, 26 files / 77 tests; no Vite/Cargo |
| Aggregate `npm test` | warm 13.109 s; first sample 55.349 s (includes compiling Rust debug) | 14.339 / 14.222 / 13.741 s; median 14.222 s; RSS ~291 MB | 55 files / 144 tests; final runs 4 named projects incl. contract integration; slight overhead vs one monolithic Vitest run, but focused web/server are independently runnable and faster than aggregate |
| Rust warm binary build | 0.229 / 0.143 / 0.117 s; median 0.143 s; RSS ~86 MB | 0.144 / 0.173 / 0.150 s; median 0.150 s; RSS ~87 MB | `cargo build --locked --bin ruangkit-core` |
| Rust cold binary build | 51.173 s; RSS 928,576 KB | 44.978 s; RSS 987,756 KB | disposed targets, `--offline` registry; same host/toolchain; local WSL2 run was 125.3 s baseline vs 153.6 s final, showing environment/filesystem noise—report both raw |
| Rust release binary build | not re-measured remotely | 103.405 s; RSS 742,488 KB | `cargo build --locked --release -p ruangkit-core --bin ruangkit-core` |
| Focused Tuya Local test | full package only | 0.217 / 0.197 / 0.201 s; median 0.201 s; RSS ~60 MB | 19 tests; dependency tree 70 nodes, zero forbidden packages |
| Focused Tuya Cloud test | full package only | 0.429 / 0.387 / 0.386 s; median 0.387 s; RSS ~67 MB | 5 tests; tree 147 nodes, no LAN/HA/CLI/API |
| Focused Zigbee test | full package only | 0.055 / 0.057 / 0.057 s; median 0.057 s; RSS ~60 MB | 2 tests; tree 29 nodes |
| Focused HA test | full package only | 0.055 / 0.052 / 0.056 s; median 0.055 s; RSS ~60 MB | 6 tests; tree 29 nodes, no SQLite/Tuya/Axum |
| Focused application test | full package only | 0.077 / 0.069 / 0.069 s; median 0.069 s; RSS ~61 MB | 3 tests; tree 43 nodes |
| Focused storage/domain/mqtt tests | full package only | storage median 0.092 s, domain 0.056 s, mqtt 0.160 s (warm) | first samples included recompilation (3.69 s / 0.39 s / 7.06 s) |

Additional final checks (remote unless noted): lint/contracts/typechecks pass;
`check:lines` pass; `check:boundaries` pass; `test:scripts` 20/20; `npm test`
55 files / 144 tests; coverage 95.62% stmts, 94.04% branch, 97.28% funcs, 97.02%
lines (baseline 94.6 / 93.11 / 95.99 / 95.92); `npm audit --omit=dev` 0
vulnerabilities; Rust fmt/check/clippy/workspace tests pass with 122 tests
baseline 119: +2 Zigbee adapter tests and one preserved Tuya Local regression
test from the moved suite; `cargo audit` 0 vulnerabilities, 2 allowed
upstream unmaintained warnings (`chrono` RUSTSEC-2026-0543,
`rustls-pemfile` RUSTSEC-2025-0134, no fixed upgrade); local isolated CLI smoke
(version/help/setup 0600 env/healthcheck exit 0/1/2) and installer bundle
build/listing passed; production/dev server smoke served `/api/health`,
`/api/openapi.json` and `/` with same-origin assets.

Not executed in this environment: Docker image build/Compose runtime (local no
docker/podman; remote docker daemon exists but no image pulls were performed),
real Mosquitto/Home Assistant runtime tests (local no mosquitto/container
runtime), and physical Tuya/Zigbee/hardware E2E (tracked by #3). These are
missing-evidence items, not passing tests.

## 7. Risks and follow-up

- Root delivery modules still access the aggregated `AppState`; narrowing each
  delivery handler onto typed service handles is recommended follow-up.
- Cloud MQTT configure orchestration remains in the API integration handler;
  session restoration is already in runtime with injected configuration.
- Generic MQTT state handling has no standalone adapter crate yet.
- Remote runtime integration containers and real-device evidence remain for #3;
  no release/signing/main-merge changes were performed.
