# Modular architecture (issue #5)

RuangKit keeps three product boundaries: Web UI, Node Cloud/Server, and the
Rust Edge Core. The repository is a modular monorepo with real Cargo crates,
npm workspace packages, named Vitest projects and TypeScript project
references. There is no service split, no independent per-feature database and
no runtime plugin loading.

This document is the maintained ownership, dependency and verification guide
for the refactor, including the bounded corrective pass for reviewer findings
R1–R6.

## 1. Starting point

Baseline: `dev` at `6bb94794b3e17292cbfef16dccd4161fbf1bfe4d` (clean).
Local environment: Linux 6.18.58.1 (WSL2), x86_64, 4 CPU, 7.8 GiB RAM; rustc/cargo
1.101.0, Node v26.15.1, npm 12.2.3.
Remote verification host (`ssh sandbox`): Linux 6.18.60, x86_64, 4 CPU,
7.8 GiB RAM, 20 GiB `/data` workspace, Docker 29.8.2; rustc/cargo 1.99.0,
Node v22.23.5, npm 10.9.9. `rsync` and `cargo-audit` are not installed remotely;
snapshots use the checked allowlist/sync script below, and a temporary copy of
the local `cargo-audit` 0.23.0 was used only for the audit and removed. No
system packages, sudo, server-wide changes or persistent remote services were
used. Local remains authoritative for source edits, Git and runtime smoke.

Baseline verification: `npm test` 55 files / 144 tests; coverage 94.6% stmts,
93.11% branch, 95.99% funcs, 95.92% lines; Rust `cargo test --all-targets` 119
tests; Cargo metadata resolved 411 nodes; Vite produced one 429.18 kB JS chunk.

## 2. Rust Cargo workspace (`ruangkit-core/`)

Root package `ruangkit-core` (library `ruangkit_core`, binary `ruangkit-core`,
version 1.3.0, one `Cargo.lock`, shared target, `[patch.crates-io]` vendor
patch and profiles) plus members under `crates/`. Resolver 2, edition 2021;
shared versions in `[workspace.dependencies]`; `vendor/rumqttc` excluded from
members.

| Crate | Responsibility | Allowed first-party normal/build deps | Public surface | Tests |
| --- | --- | --- | --- | --- |
| `rk-domain` | Canonical device/command model, validation, identity, topic/command policy; optional `schema` feature | none | `rk_domain::*` | 4 |
| `rk-security` | Core key, constant-time token checks, hashing | none | `rk_security::*` | 1 |
| `rk-storage` | SQLite schema/migrations, registry, journal, tokens, legacy sync, encrypted secret store | `rk-domain`, `rk-security`, `rk-adapter-zigbee` | `rk_storage::{registry,persistence,secret_store}` | 17 |
| `rk-adapter-tuya-local` | Tuya LAN framing, v3.3/3.4/3.5 crypto/session, bounded private-IP TCP and local-key decode | none | `rk_adapter_tuya_local::{tuya,tuya_local}` | 19 |
| `rk-adapter-tuya-cloud` | Region-allowlisted signed Tuya OpenAPI v2 client | none | `rk_adapter_tuya_cloud::*` | 5 |
| `rk-adapter-zigbee` | Pure Zigbee2MQTT exposes → canonical capability translation | `rk-domain` | `rk_adapter_zigbee::derive_zigbee_capabilities` | 2 |
| `rk-mqtt` | Broker URL/TLS validation, rumqttc client, Cloud MQTT envelopes/coalescing | none | `rk_mqtt::*` | 17 |
| `rk-integration-ha` | Pure Home Assistant MQTT Discovery/state/command translation | `rk-domain` | `rk_integration_ha::*` | 6 |
| `rk-application` | Canonical command router against application-owned ports (`CommandRepository`, `CommandDispatcher`, `CommandEvents`); locks/idempotency/timeouts | `rk-domain` | `rk_application::*` | 3 |
| `rk-integration-northbound` | Northbound MQTT/HA config, topics, worker and inbound sets through `NorthboundHost` | `rk-domain`, `rk-storage`, `rk-mqtt`, `rk-integration-ha`, `rk-application` | `rk_integration_northbound::*` | 6 |
| `ruangkit-core` root | Composition/binary, compatibility re-exports, runtime services, REST API, CLI/TUI/updater/service modules | all workspace crates | `ruangkit_core::{api,cli,config,envfile,service,updater,runtime,...}` | 27 lib + 13 CLI + 2 contract |

**Cargo boundary policy (R1):** `scripts/check-boundaries.mjs` validates normal/
build edges against explicit allowed edges, validates every test-only
dependency against an explicit per-crate allowlist (`rk-application` may dev-depend
on `rk-storage`, `rusqlite`, `secrecy`, `serde_json`, `tokio`; `rk-storage` on
`tempfile`; root on `http-body-util`, `tokio-test`; all other crates have an
empty dev allowlist), rejects unknown workspace members/crate edges, detects
cycles including dev edges, and walks resolved Cargo metadata normal/build
reachability to reject direct **and transitive** forbidden dependencies.
Evidence: ceiling counts in focused trees are Tuya Local 70, Tuya Cloud 147,
Zigbee 29, HA 29, Domain 27, Security 32, Application 43, Storage 79, MQTT 183,
Northbound 232; root tree 395 / workspace metadata 421 nodes.

**Rust boundary guard (R1):** TypeScript/JS sources (including tooling/config)
are parsed with the installed TypeScript compiler API (`typescript/sync` +
`typescript/ast`), not a fragile regex. It resolves relative, `@/` alias and
workspace-package specifiers and covers `import`, `import type`, named/type/
star re-exports, import-equals/require, literal dynamic imports and non-literal
dynamic/require rejection, plus JSX/template text without false positives.
Prohibited edges include cross-app imports, direct contracts internals,
`@ruangkit/contracts` subpaths, unknown/undeclared workspace packages, package
level cycles (imports + manifests + tsconfig references), file cycles, web
feature cross-imports, server feature edges outside the explicit allowlist, and
server domain implementation imports. Tooling/config files are audited against
the root package manifest (`mqtt` is declared as root tooling devDependency).
Tests in `scripts/test/check-boundaries.test.mjs` exercise the real parser and
guard through temporary fixtures (positive + negative cases).

### Runtime wiring and deviations

- `src/runtime/command.rs` implements command ports on `AppState`;
  `src/runtime/sessions.rs` owns local MQTT/Zigbee telemetry sessions, Tuya
  Local polling sessions, and restore orchestration; `src/runtime/adapters.rs`
  owns adapter config lookup/decrypt/publish helpers; northbound worker uses
  `NorthboundHost` implemented in `src/runtime/northbound_host.rs`.
- Cloud MQTT configure orchestration remains in the API integration handler and
  is injected into runtime session restoration as a callback (no runtime→API
  import). Generic MQTT state mapping has no standalone adapter crate yet.
- Root delivery modules still aggregate `AppState`; lower crates never depend
  on root and use narrow ports. Splitting every delivery handler onto separate
  typed handles remains follow-up hardening, not needed for feature isolation.

## 3. npm workspaces and TypeScript projects

Private root `package.json` workspaces: `packages/contracts` (`@ruangkit/contracts`),
`apps/web` (`@ruangkit/web`), `apps/server` (`@ruangkit/server`); single
`package-lock.json`; stale `bun.lock` removed after audit (no Bun scripts/docs/
CI references). Unused baseline dependencies removed; each package declares
its own direct dependencies. Root devDependencies include shared orchestration
tooling (`typescript`, `vitest`, `tsx`, `@vitejs/plugin-react`,
`@vitest/coverage-v8`) and `mqtt` for runtime test scripts.

| Package | Responsibility | Runtime deps | Dev/tooling deps |
| --- | --- | --- | --- |
| `@ruangkit/contracts` | Neutral wire types and problem/trace/WS/standards helpers | none | typescript, vitest |
| `@ruangkit/web` | `src/app` shell/session composition, `src/features/*`, `src/shared/*` | contracts, react, react-dom, lucide-react | vite, plugin-react, tailwind, testing-library, jsdom, typescript, vitest |
| `@ruangkit/server` | `src/features/*`, `src/domain`, `src/infrastructure`, thin `src/server.ts` | contracts, express, helmet, dotenv, mqtt, ws, undici, google-auth-library, vite (dev middleware) | tsx, typescript, vitest, @types/* |

TypeScript: `tsconfig.base.json`; composite contracts library emitting JS +
declarations to `dist/`; web/server composite declaration-only projects under
`.tsbuild/`; separate test tsconfigs; root references. Contracts public root is
the only export. `packages/contracts/test/standards.test.ts` imports the public
source entry `../src/index.ts` (so coverage includes contracts).

**Clean focused builds (R4):** root `build:web` and package `@ruangkit/web`
build explicitly compile contracts (`tsc -b packages/contracts/tsconfig.json`)
before Vite; root/package test entrypoints build contracts before Vitest; root
`build:server`/`lint:web`/`lint:server` use project references. Verified from a
fresh job without outputs: `npm ci` (plain documented/CI command), clean
`npm run build:web` creates contracts dist and web dist, and a controlled
contracts source change (`__r6BenchmarkMarker`) appeared in
`packages/contracts/dist/standards.js/.d.ts` and the consumer
`npm run lint:web` passed. Root `test:web`/`test:server`/`test:contracts`
delegate to `scripts/run-tests.mjs` project selection. `npm test` arguments are
validated: `--coverage`, `--reporter <value>`/`--reporter=...` and project names
are supported; unknown flags reject with exit 2 (regression tested in
`scripts/test/run-tests.test.mjs`).

### Web architecture

`apps/web/src/app` shell (`App.tsx`, lazy module-scope views/modals with
Suspense, `useRuangKitStore.ts` session composition, selectors/session wiring).
Feature slices under `src/features/<feature>` for auth, dashboard, devices,
automations, hardware, energy, activity, profile/settings, presentation and
overlays; shared UI/transport/utils/navigation/toast messages under
`src/shared`. One authoritative token/WebSocket/toast lifecycle remains in the
session hook; feature action hooks own their command payloads. Production build
emits lazy chunks (initial JS 271.40 kB vs baseline 429.18 kB).

### Server architecture

`apps/server/src/server.ts` is a thin composition/middleware entrypoint;
feature route modules (`features/auth/authRoutes.ts`,
`features/installer/installerRoutes.ts`, `features/core/coreRoutes.ts`,
`app/systemRoutes.ts`, `app/http.ts`) mount HTTP routes. Use-case commands live
in vertical features; `WorkspaceUseCases` composes `WorkspaceRuntimeUseCases`.
Shared SQLite/realtime/registry/MQTT infrastructure stays centralized.

## 4. Focused commands and tooling

```bash
npm ci                           # verified plain command (no --ignore-scripts)
npm run lint | lint:web | lint:server
npm run build | build:web | build:server
npm test                         # aggregate 3 default Vitest projects (web, server, contracts); excludes integration
npm run test:web                 # no Cargo/server/Vite build
npm run test:web -- --related <path>  # scoped Vitest run for changed source/test files
npm run test:server
npm run test:contracts
npm run test:integration         # builds/finds verified Core binary
npm run test:pg                  # Postgres integration repositories (isolated DB)
npm run test:coverage
npm run check:lines | check:boundaries | check:theme
npm run test:scripts
npm run affected -- --local --dry-run
npm run affected:fast            # bounded parallel (--jobs 4) + --scoped-tests (conservative full fallback on contracts/global/deleted paths)
npm run affected -- --base <ref> --head <ref> --dry-run   # --run executes
node scripts/core-provenance.mjs digest|build|verify ...
node scripts/core-provenance.mjs build --root . --profile debug --artifact-dir <new-dir>
node scripts/sync-remote.mjs --host sandbox --remote-root rk-issue5 --job <id> [--include <new-source-path>] --run 'npm ci && npm test'
node scripts/sync-remote.mjs --host sandbox --remote-root rk-issue5 --cleanup-job <id>
# ruangkit-core/
cargo fmt --all --check
cargo check --locked --workspace --all-targets
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
cargo build --locked --release -p ruangkit-core --bin ruangkit-core
cargo audit
```

**Core provenance (R2a):** `scripts/lib/core-build-inputs.mjs` is the single
deterministic production build-input policy shared by provenance digests and
remote snapshot sync. It covers root/crate/vendor Cargo manifests and
`Cargo.lock`, optional `build.rs`, `.cargo/config*`, rust-toolchain files, all
files under root/crate/vendor `src` (including referenced non-Rust files),
root `include!`/`include_str!`/`include_bytes!` targets, and non-`CARGO_*`
compile-time environment inputs (explicit public allowlist:
`CORE_SIGNING_PUBLIC_KEY`; unknown names fail closed). Vendor test, example,
bench and certificate directories (`tests`, `certs`, `examples`, `benches`,
including cfg(test) include references such as `broker.example.crt`/`.key`)
are not production inputs. Required inputs must exist as regular files;
symlinks and missing include targets fail closed. Local and remote digests
therefore hash the same production files without private credentials or test
certificate fixtures.

`scripts/core-provenance.mjs build` is a trusted build wrapper implemented in
`scripts/lib/core-build.mjs`; it no longer stamps an arbitrary existing binary
(and rejects `--binary`). Under a target build lock it recomputes the source
digest and bound build configuration (profile, sorted features, explicit host
target, `RUSTFLAGS`/`CARGO_ENCODED_RUSTFLAGS`, public compile-time env,
toolchain, git revision), runs Cargo with `--locked --manifest-path --bin
ruangkit-core --profile --target --message-format=json-render-diagnostics`
(plus explicit `--features`), captures the actual produced executable from
Cargo's JSON `compiler-artifact` record, validates its profile/features/target
directory/regular-file status, recomputes source/config/git inputs after the
build (failing on source/config mutation during build), and publishes an
immutable `binary + .provenance.json` pair into a new artifact directory
(refusing overwrite). The pair is verified before the lock is released.
Manifest schema version 2 binds version, binary SHA-256, source digest/count,
input digest, build-config digest, target/ABI, profile, features, rustflags,
public compile-time env, toolchain release/host, commit/dirty and snapshot id.
`verify` always checks the manifest against current local sources, current
public env/flags and explicit expected profile/features/target (CLI defaults:
debug/empty features; `--profile`/`--features`/`--target` select requested
config), rejects post-hoc/unbound manifests, and runs the binary `version`
check. `scripts/run-tests.mjs` builds/verifies via the wrapper; CI/runtime
workflows call the wrapper; `RustCoreContract.test.ts` and runtime scripts pass
the expected profile/features from `RUANGKIT_CORE_PROFILE`/
`RUANGKIT_CORE_FEATURES`. Negative tests cover vendor cert exclusion, required
input/symlink/unknown-env failures, fake-Cargo wrapper capture/failure/source
mutation/overwrite, stale same-version source change, tampering, target/
profile/features/env/flag mismatch, CLI fail-closed behavior and deterministic
manifests. Verification is integrity/freshness within the trusted sandbox, not
release signing.

**Snapshot sync (R2b):** `scripts/sync-remote.mjs` defaults to tracked/staged
files (`git ls-files --cached`) plus explicitly approved new source paths via
repeatable `--include <path>`; untracked source is reported as omitted, and
missing required Core production inputs stop the sync with reasons (denied vs
unapproved/untracked) rather than syncing a different input. Snapshot
collection uses `lstat` and rejects symlinks/non-regular entries. SSH alias,
remote root, job names and include paths are strictly validated (relative safe
root, no `.`/`..`/absolute/control characters). Each sync creates a fresh
unique job directory by default via atomic exclusive `mkdir` (no check-then-
create race) and refuses an existing explicit `--job`; failures after
acquisition remove only the directory acquired by that operation, and other
jobs are never deleted or overwritten. Each job has a synchronized lifecycle in
`.rk-state`: extraction writes `idle` for non-run jobs or `queued` for `--run`
jobs; the run holds a per-job `flock`, transitions to `running`, and records
`completed` on exit (including nonzero runs). `--cleanup-job <id>` requires our
`.rk-snapshot.json` metadata and an `idle`/`completed` state, acquires the
per-job lock non-blocking, rechecks state, and removes only that validated job
directory; queued/running/busy jobs are refused. Local files are re-hashed after
archive creation to detect changes during snapshot preparation. The archive
SHA-256 is checked before extraction; a transient per-file manifest is then
verified inside the fresh job by Node, checking every extracted path,
regular-file type, per-file SHA-256, unexpected/missing files, overall snapshot
digest and file count before writing state/metadata and deleting the transient
files. No secrets/keys/certs/databases/logs/generated trees are transferred.
`--run` executes under the exclusive shared cache `flock` plus the per-job lock
with persistent `caches/cargo-target` and `caches/npm` preserved; the Core
build wrapper also serializes target/artifact publication, preventing
overlapping jobs from racing shared caches or overwriting artifacts. Tests use
harmless real fixtures for approval/policy, tracked-only default, explicit
include, omitted required input, symlink rejection, rename/deletion/no-HEAD,
overlapping jobs, overwrite refusal, concurrent same-name reservation races,
active-job cleanup refusal/completion cleanup, scoped cleanup, local mutation
during snapshot, post-extraction digest mismatch and unsafe argument
rejection.

**Affected planner (R3):** `scripts/affected.mjs` combines Cargo metadata
(normal + dev dependents), TS import graph, workspace manifests and tsconfig
project references; rejects unknown package edges/graphs and package cycles
with conservative full verification; uses NUL-separated `git diff
--name-status -z -M`/`git status --porcelain=v1 -z`; unions worktree, cached
(staged, including staged-then-reverted-in-worktree), rename old/new, deletion
and untracked paths; handles no-HEAD repositories; validates base/head
freshness against the checked-out HEAD and clean worktree (conservative full on
mismatch/dirty); classifies only the explicit harmless docs allowlist as
docs-only (docs/integrations executable fixtures, AGENTS, etc. stay
conservative). Source changes always select `repo:lines` and `repo:boundaries`.
Cross-boundary Core client/coreClient/registry/cloud-producer changes reverse
closure and integration tests select `integration:test`. Full conservative
plans select true aggregate static gates (`repo:lines`, `repo:boundaries`,
`repo:scripts`, `repo:npm-audit`, `contracts:build/test`, web/server
lint/test/build, `cargo:fmt`, `cargo:check`, `cargo:clippy`, `cargo:test`,
`cargo:release`, `cargo:audit`, `integration:test`) and print an explicit note
that runtime/Docker acceptance remains separately documented. Per-package Cargo
commands use `cargo check|test|clippy --locked -p <crate> --all-targets` in
dependency order; integration runs last. `--run` smoke tests in
`scripts/test/affected.test.mjs` use real temporary Git/package/Cargo fixtures
and a fake Cargo command logger to verify ordering, exit propagation (exit 7/23
stops later tasks) and no duplicate package commands. Planner scope is
package-level for web/server; focused filtered tests remain documented/runnable.

## 5. Compatibility invariants

Preserved REST paths/methods, bearer scopes and RFC 9457 problem details,
OpenAPI/AsyncAPI/fixtures, WS envelopes/actions, SQLite schema/WAL/migrations
and file modes, encrypted secrets, command idempotency/journal, MQTT/HA topic/
ACL rules, Tuya LAN v3.3/3.4/3.5 + Cloud security, Zigbee/HA defaults,
installer artifact/version/signing inputs, CLI commands/JSON/exit codes and
same-origin web serving. No new mandatory configuration or wire version.

## 6. Verification, benchmarks and runtime integration

### Remote checks (R2a/R2b final snapshot)

Environment: `ssh sandbox` as in section 1, fresh isolated jobs created by
`scripts/sync-remote.mjs`, plain `npm ci` (272 packages, exit 0; upstream deprecation warning recorded),
persistent `CARGO_TARGET_DIR`/npm cache under `rk-issue5/caches`. Completed
development jobs and old generated verified-artifact copies were removed with
the explicit scoped cleanup path; persistent dependency/incremental caches were
not pruned. Docker/runtime tests used temporary isolated
containers/networks/volumes/credentials and the pulled pinned images/created
Docker assets were removed afterwards.

| Check | Result |
| --- | --- |
| `npm ci --no-audit --no-fund` in fresh job | PASS (272 packages; plain documented command, no ignore-scripts; upstream deprecation warning for transitive `node-domexception@1.0.0` recorded and accepted) |
| `npm run lint` / `check:lines` / `check:boundaries` | PASS; 0 lines violations; boundary guard passes real repo |
| `npm run test:scripts` | PASS, 53/53 (boundary/affected real fixtures, shared input policy, trusted build wrapper, sync safety incl. atomic reservation and active cleanup lifecycle, line, run-tests) |
| `npm run build` | PASS (contracts, web Vite lazy chunks, server) |
| `npm test` | PASS, 55 files / 144 tests (including Rust Core contract with wrapper-built verified artifact; expected error-path `console.error` assertions are not warnings) |
| `npm audit --omit=dev` | PASS, 0 vulnerabilities |
| Rust workspace checks (from R1-R6 pass; no Rust source changed in R2a/R2b) | fmt/check/clippy/test PASS, 122 tests; release build PASS; cargo audit 0 vulnerabilities with 2 documented upstream unmaintained warnings (chrono/rustls-pemfile, no fixed upgrade) |
| Runtime: `test:mosquitto` (Docker, pinned eclipse-mosquitto digest) | PASS: authenticated northbound/local MQTT, command -> observed state -> confirmed ack, retained replay/expiry/ACL/cross-core rejected, cleanup, SIGTERM offline |
| Runtime: `test:homeassistant` (Docker, pinned HA + Mosquitto digests) | PASS: discovery, 80% <-> HA 204, service round trip, disable cleanup/entity removal |
| Runtime: `test:resource-sim` (Docker Mosquitto) | PASS: 5 devices/20 state messages, outage detection, reconnect, REST p95 5 ms, Core RSS ~27 MB |
| Exact artifact proof local -> sandbox -> local | PASS: local/remote Core source digest equal (`6807909c262a8c91353cc753052d48c73f2de72e1509170de600b9806b2d4102`, 141 files); wrapper built from Cargo JSON artifact remotely with schema-2 manifest; SCP retrieved binary+manifest to local temp; local SHA-256 matched manifest, ELF x86-64 GNU/Linux glibc dynamic; local checkout verify passed; isolated CLI version/help/setup(0600 .env + 0600 DB)/healthcheck(exit 1 without service) smoke passed |
| Negative provenance proofs | PASS: tampered binary fails SHA; release profile/extra features/aarch64 target mismatches fail; stale temp checkout after actual Core source edit fails source digest; `core-provenance build --binary` exits 2 (no post-hoc stamping); fake-Cargo tests cover build failure, source mutation during build and artifact overwrite refusal |
| Negative sync proofs | PASS: overlapping jobs preserved, explicit job overwrite refused, scoped cleanup only with metadata marker (preserves caches/other jobs), untracked required Core input fails unless explicitly included, denied explicit include fails, symlink rejection, local mutation during snapshot detection, post-extraction per-file digest mismatch fails closed, unsafe host/root/job/include rejected |
| Accepted upstream warnings (post-issue #20) | Node 26 emits no experimental `node:sqlite` warning; `npm ci` still emits the upstream deprecation warning for transitive `node-domexception@1.0.0` via `google-auth-library` 11.x → `gaxios`/`node-fetch` 3/`fetch-blob`, plus npm's `allowScripts` advisory for `esbuild`. These are recorded upstream warnings, not failures; no global warning suppression, dependency downgrade or broad override is used. |

Post-issue #20 modernization (2026-12-31): Node 26.15.1 / Rust 1.101.0 are current; `npm audit` reports 0 vulnerabilities (360 lock packages), `cargo audit` reports 0 vulnerabilities and 0 warnings (424 crates), and the shipped Core/Mosquitto/Zigbee2MQTT images scan with 0 Trivy findings. `chrono` was replaced with `time`, `rustls-pemfile` was removed from vendored `rumqttc`, and the obsolete vendor `Cargo.lock` was deleted. See [stack-modernization.md](stack-modernization.md) for exact before/after versions, migrations, commands and upstream limitations (including the test-only Home Assistant image advisory findings).

Not run: native Windows/macOS installer lifecycle, physical device/LAN E2E,
real credentials/release signing (deferred to #3; no hardware, release, tag,
CI, merge or publish action). The exact final commit SHA, artifact SHA-256,
snapshot digest and command transcript are recorded in the issue #5 report.
Verification is integrity/freshness within the trusted sandbox, not release
signing.

### Controlled edit benchmarks (R6)

Same remote host, baseline `6bb9479` snapshot in a separate synced job/cache,
final snapshot in another; each scenario applies an identical harmless comment
edit locally, syncs, installs with `npm ci`, then runs the listed command 3
times. Sample 1 after each edit is the fresh compile (Cargo `Compiling` lines
verified); samples 2–3 are warm. Values are wall seconds (median of 3; RSS KB
from first sample); baseline uses filtered equivalent tests where the old
monolith had no focused command.

| Scenario | Baseline command / result | Final command / result | Notes |
| --- | --- | --- | --- |
| Tuya Local test edit | `cargo test --locked --lib tuya_local`: fresh 9.514 s (1 crate compile, 14 tests), warm 0.294/0.271 (median 0.2825 s), RSS 927,592 KB | `cargo test --locked -p rk-adapter-tuya-local --all-targets`: fresh 1.589 s (1 crate compile, 19 tests), warm 0.208/0.213 (median 0.2105 s), RSS 243,804 KB | ~83% faster fresh, ~25% faster warm; focused crate avoids root compilation |
| Tuya Local binary rebuild | `cargo build --locked --bin ruangkit-core`: fresh 10.986 s (1 crate compile), warm 0.145/0.136 (median 0.1405 s), RSS 929,428 KB | same command: fresh 12.068 s (6 crates compiled), warm 0.187/0.155 (median 0.171 s), RSS 985,344 KB | Full relink remains mandatory; final fresh full binary rebuild is ~1.1 s slower than monolith; crate test is the fast focused path (no universal speed-up claim) |
| Zigbee edit | `cargo test --locked --lib profile_validation_zigbee`: fresh 8.460 s (1 test), warm 0.136/0.132 (median 0.134 s), RSS 917,932 KB | `cargo test --locked -p rk-adapter-zigbee --all-targets`: fresh 0.420 s (2 tests), warm 0.063/0.069 (median 0.066 s), RSS 163,232 KB | Independent adapter crate; ~95% faster fresh |
| HA mapping edit | `cargo test --locked --lib home_assistant`: fresh 8.623 s (7 tests), warm 0.151/0.134 (median 0.1425 s), RSS 930,400 KB | `cargo test --locked -p rk-integration-ha --all-targets`: fresh 0.470 s (6 tests), warm 0.066/0.070 (median 0.068 s), RSS 184,232 KB | No runtime/SQLite/Tuya graph; ~95% faster fresh |
| Dashboard edit | `npx vitest run src/test/components/views/DashboardView.test.tsx`: 1.268/1.173/1.227 → median 1.227 s (2 tests); `npm run build`: 0.607/0.613/0.621 → median 0.613 s; `npx tsc --noEmit`: 0.508/0.465/0.462 → median 0.465 s | `npx vitest run --project web apps/web/test/features/dashboard/DashboardView.test.tsx`: 1.387/1.303/1.267 → median 1.303 s (2 tests); `npm run build:web`: 1.071/0.943/0.723 → median 0.943 s; `npm run lint:web`: 0.641/0.347/0.323 → median 0.347 s | Filtered test ~6% slower (Vitest project overhead); typecheck ~25% faster. Final `build:web` includes explicit contracts prebuild + lazy chunks; baseline `build` is Vite-only—not strictly like-for-like |
| Auth edit | `npx vitest run server/test/application/AuthUseCases.test.ts`: 4.090/4.060/3.829 → median 4.060 s (5 tests); `npx tsc --noEmit`: 0.578/0.455/0.539 → median 0.539 s | `npx vitest run --project server apps/server/test/features/auth/AuthUseCases.test.ts`: 3.826/3.769/4.332 → median 3.826 s (5 tests); `npm run lint:server`: 0.620/0.507/0.288 → median 0.507 s | ~6% faster filtered test; baseline tsc covers whole repo while final lint is server project only—scope difference documented |

Earlier warm aggregate measurements remain: remote warm `npm test` baseline
13.109 s vs final 14.222 s median (+8.5%, four isolated projects/contract
startup) while focused web/server tests are independently runnable; full
`npm run build` final does extra contracts/server validation, so not like-for-like
with baseline Vite-only build. Cold Cargo baseline 51.173 s vs final 44.978 s
(remote single sample, disposable targets); local WSL2 cold showed the opposite
direction (125.3 vs 153.6 s), demonstrating filesystem/CPU noise. Peak RSS from
the controlled samples above is reported per scenario; no unmeasured claim of
universal speed-up is made.

## 7. Risks and follow-up

- Root delivery modules still aggregate `AppState`; typed per-delivery handles
  remain follow-up hardening. Cloud configure core remains in API; generic MQTT
  state mapping has no standalone adapter crate yet (not needed for current
  isolation gates).
- Affected planning is package-level for web/server; focused feature tests
  remain explicit commands. Deterministic full rebuilds/caches can require root
  relinking after Rust feature edits (measured above).
- Native Windows/macOS installers, physical Tuya/Zigbee hardware, live LAN
  discovery, installed-service lifecycle and release-signing end-to-end remain
  #3 acceptance items; no release or remote CI was triggered.
