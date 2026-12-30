# Modular architecture (issue #5)

RuangKit keeps three product boundaries: Web UI, Node Cloud/Server, and the
Rust Edge Core. The repository is a modular monorepo with real Cargo crates,
npm workspace packages and TypeScript projects. There is no service split and
no second database.

This document is maintained alongside the refactor. It records baseline
evidence, ownership, allowed dependency directions, public interfaces, command
mapping and compatibility invariants.

## 1. Baseline (dev at `6bb94794b3e17292cbfef16dccd4161fbf1bfe4d`)

Environment: Linux 6.18.58.1 (WSL2), x86_64, 4 CPU, 7.8 GiB RAM, 838 GiB free.
Toolchain: rustc/cargo 1.101.0, Node v26.15.1, npm 12.2.3. Working tree clean.

Lockfiles: `package-lock.json` sha256 `9e0f4b23…bdc9c` (canonical for CI),
`ruangkit-core/Cargo.lock` sha256 `a601b24e…eea4647`, `bun.lock` sha256
`d43c76cd…3ed86` (legacy, retained; npm is canonical).

Baseline verification (local):

| Command | Result |
| --- | --- |
| `npm run lint` | pass (tsc --noEmit) |
| `npm run check:lines` | pass (<= 800 lines) |
| `npm run test:scripts` | pass, 5 tests |
| `npm test` (Vitest) | pass, 55 files / 144 tests (40 test files under `src/test`, 15 under `server/test`; 27 server + 28 web files including helpers) |
| `npm run build` (warm) | pass, 3.73 s (Vite 8.4.6, 1689 modules, single 429.18 kB JS chunk) |
| `cargo fmt --all --check` | pass |
| `cargo clippy --locked --all-targets -- -D warnings` | pass |
| `cargo test --locked --all-targets` | pass, 119 tests (104 lib, 13 binary CLI, 2 MQTT contract) |
| `cargo build --locked --bin ruangkit-core` (warm) | pass, 1.11 s |

Baseline inventory: one Rust package with all heavy dependencies (axum,
rusqlite, rumqttc, reqwest, ratatui, clap), one npm manifest mixing React and
Node, one TypeScript project, and one test tree shared by web and server.
`server/infrastructure/*`, `server/application/*` and `server/domain/ports.ts`
import `src/types/iot.ts` and `src/domain/standards.ts` across the component
boundary. `RustCoreContract.test.ts` invokes `cargo build` from a test.

### Baseline dependency hotspots

- `ruangkit-core`: one package resolves 411 Cargo nodes; every feature check
  compiles the full dependency union including axum, reqwest, rumqttc, rusqlite,
  ratatui and clap.
- Rust command routing (`src/command.rs`) calls `crate::api::*` helpers and
  concrete adapters directly, and all handlers/workers share broad `AppState`.
- Web `App.tsx` eagerly imports every view and modal; `useRuangKitStore.ts`
  mixes auth, WS transport, notifications and all feature actions.
- Node server imports frontend sources and composes all routes in `server.ts`.

## 2. Target ownership and dependency graph

### Rust Cargo workspace (`ruangkit-core/`)

The existing root package remains `ruangkit-core` (lib `ruangkit_core`, binary
`ruangkit-core`, version source, shared target directory), with workspace
members under `crates/` and a single `Cargo.lock`. `[patch.crates-io]` for
vendored `rumqttc` and profiles stay in the workspace root; `vendor/` is
excluded from members.

| Crate | Responsibility | Direct dependencies (normal) | Public surface |
| --- | --- | --- | --- |
| `rk-domain` | Canonical device model, validation, identity/topic/command policy, pure conversions | rand, serde, serde_json, chrono, optional utoipa (`schema` feature) | `rk_domain::*` |
| `rk-security` | Core key/token hashing/constant-time checks | rand, secrecy, sha2, subtle, zeroize | `rk_security::*` |
| `rk-storage` | SQLite schema/migrations, registry, command journal, scoped tokens, legacy sync, encrypted secret store | `rk-domain`, `rk-security`, rusqlite, aes-gcm, base64, rand, serde_json, chrono, thiserror, zeroize | `rk_storage::{registry,persistence,secret_store}` |
| `rk-adapter-tuya-local` | Tuya LAN framing, v3.3/3.4/3.5 crypto, bounded private-IP TCP exchange | aes, aes-gcm, base64, bytes, crc32fast, hmac, rand, serde_json, sha2, tokio, tokio-util, zeroize, chrono | `rk_adapter_tuya_local::{tuya,tuya_local}` |
| `rk-adapter-tuya-cloud` | Region-allowlisted signed Tuya Cloud HTTP client | hmac, reqwest, secrecy, serde, serde_json, sha2, thiserror, tokio, zeroize | `rk_adapter_tuya_cloud::*` |
| `rk-mqtt` | Broker validation/TLS client setup, Cloud MQTT envelopes/telemetry, generic publish | bytes, futures-util, hmac, rand, rumqttc, secrecy, serde_json, sha2, tokio, tokio-util, tracing | `rk_mqtt::*` |
| `rk-integration-ha` | Pure Home Assistant discovery/state/command translation | `rk-domain`, serde_json | `rk_integration_ha::*` |
| `rk-application` | Canonical command router against application-owned repository, adapter-dispatch and event ports; locks, idempotency, timeouts | `rk-domain`, futures-util, serde_json, tokio, tracing | `rk_application::*` |
| `rk-integration-northbound` | Northbound MQTT/HA config, topics, worker and inbound command handling via injected host port | `rk-domain`, `rk-storage`, `rk-mqtt`, `rk-integration-ha`, `rk-application`, tokio, rumqttc, rusqlite, serde_json, uuid, hex? (see manifest) | `rk_integration_northbound::*` |
| `ruangkit-core` (root) | Composition root, binary, compatibility facade, runtime service wiring, REST API, CLI/TUI/router/updater/service maintenance | workspace crates + axum, clap, etc. | `ruangkit_core::{api,cli,…}` and re-exports |

Allowed edges: root -> all crates; northbound -> domain/storage/mqtt/HA/application;
application -> domain only; storage -> domain + security; HA -> domain;
adapters/mqtt/security independent. Prohibited: cycles; feature crates or
application importing root/API/Axum; HA importing storage/Tuya; Tuya Local or
Cloud importing each other, MQTT broker, SQLite, CLI or HTTP server; domain
importing HTTP/SQLite/MQTT/utoipa unless the `schema` feature is enabled.

### npm workspaces and TypeScript projects

```
/
  package.json                  # private workspace root orchestration
  packages/contracts/           # @ruangkit/contracts: neutral wire types + standard helpers
  apps/web/                     # React/Vite app: src/app, src/features, src/shared, test
  apps/server/                  # Express/Node app: src/app, src/features, src/infrastructure, test
  tsconfig.json                 # project references / aggregate check
```

- `@ruangkit/contracts` exports neutral JSON/WS/Problem/standard/topic/device
  types and helpers; it has no DOM or Node runtime imports.
- Web owns UI-only presentation state and feature slices. Server owns
  persistence, auth and cloud integration types. Neither imports the other.
- Separate tsconfigs with composite/incremental builds: contracts -> server and
  web; tests have their own configs and never enter production builds.
- Root scripts delegate to workspace scripts and preserve documented commands.

### Node server features

`apps/server/src/features/<feature>` owns vertical slices: auth, workspace,
devices, automations, presentation, telemetry, core-management, integrations,
installer, settings. Shared infrastructure (DB, realtime hub, core registry,
MQTT) is injected through narrow interfaces. `server.ts` becomes a thin
composition/mounting entry point or compatibility re-export.

### Web features

`apps/web/src/features/<feature>` owns views, modals, hooks/model/actions and
validation; `src/app` owns shell/navigation; `src/shared` owns UI primitives,
transport, session and theme. The store is split into feature selectors/actions
over one shared session/realtime transport. Suitable views/modals are
`React.lazy` with Suspense/error boundary at module scope.

### Focused tests and tooling

- Vitest named projects: `web`, `server`, `contracts`, `integration` with
  separate setup/include globs; no duplicate discovery or pass-with-no-tests.
- CLI scripts: `test:web`, `test:server`, `test:contracts`, `test:integration`,
  `lint:web`, `lint:server`, `build:web`, `build:server`, plus Cargo `-p` checks.
- `scripts/check-boundaries.mjs` validates Cargo metadata edges and TS import
  graph (including type-only/reexports/dynamic) with negative fixtures.
- `scripts/affected.mjs` computes reverse-transitive affected tasks from git
  diff/base-head using Cargo metadata, npm manifests and TS references.
- `RustCoreContract.test.ts` consumes `RUANGKIT_CORE_BIN` or a verified fresh
  binary; missing/stale binaries fail clearly.

## 3. Compatibility invariants

No wire protocol, SQLite schema/migration, token/scoping, topic/ACL, TLS,
signing/installer/artifact path, package version, CLI command/flag/exit code,
OpenAPI/AsyncAPI or runtime deployment behavior changes. All existing tests and
assertions move to mirrored component-owned `test/` paths without weakening.
CI, runtime-integration, signing and release workflows stay
`workflow_dispatch`-only; no remote workflow is triggered by this work.

## 4. Migration steps

1. Phase A baseline, inventory, architecture doc and issue comment.
2. Phase B Rust workspace: Tuya Local/Cloud pilot, domain/storage/security,
   MQTT/HA/northbound, application command ports, runtime wiring.
3. Phase C npm workspaces, `@ruangkit/contracts`, TS project references and
   independent web/server tasks.
4. Phase D server feature slices and thin composition root.
5. Phase E web feature slices, store split, lazy loading.
6. Phase F Vitest projects, focused scripts, contract binary enforcement,
   affected planner, boundary guard, Docker/installer/CI path updates.
7. Phase G benchmarks and full local verification; final issue report.
