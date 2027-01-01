# Full-stack modernization (issue #20)

Verified on 2026-12-31 against live npm, crates.io, GitHub, Docker Hub and
GitHub Container Registry metadata. No prereleases were selected. This document
records the before/after versions, breaking-change migrations, security scan
evidence and remaining upstream limitations.

## Version inventory

### Node / TypeScript web, server and contracts

| Package / runtime | Before | After |
| --- | --- | --- |
| Node.js (local + CI) | 22.23.5 / CI `22` | 26.15.1 / CI `26` |
| React / React DOM | 19.3.1 | 19.3.1 (manifest ranges refreshed to `^19.3.1`) |
| react-grid-layout | 3.1.0 | 3.1.0 |
| lucide-react | 0.546.0 | 1.98.0 |
| Vite / @vitejs/plugin-react | 8.4.6 / 6.4.0 | 8.4.6 / 6.4.0 |
| TypeScript | 7.1.2 | 7.1.2 |
| Tailwind CSS / @tailwindcss/vite | 4.3.5 / 4.3.5 | 4.3.5 / 4.3.5 |
| Vitest / @vitest/coverage-v8 | 5.1.2 / 5.1.2 | 5.1.2 / 5.1.2 |
| jsdom | 31.3.0 | 31.3.0 (`agentation` removed during public-readiness cleanup for Apache-2.0/OSI license compatibility) |
| Express / @types/express | 4.22.3 / 4.17.25 | 5.3.0 / 5.0.6 |
| dotenv | 17.4.2 | 18.0.10 |
| @types/node | 22.20.8 | 26.6.12 |
| tsx | 4.23.16 | 4.23.18 |
| mqtt / ws | 5.18.1 / 8.23.4 | 5.18.1 / 8.23.4 |
| helmet / google-auth-library / undici | 9.0.0 / 11.4.1 / 8.14.1 | 9.0.0 / 11.4.1 / 8.14.1 |

All remaining direct npm manifests were refreshed to their current latest
stable versions; `npm outdated` is empty. `package-lock.json` was regenerated
with normal `npm install` tooling (no `--force`, `--legacy-peer-deps` or
overrides). Clean `npm ci --no-audit --no-fund` installed 269 packages.

### Rust Core workspace

Toolchain: `rustc`/`cargo` 1.100.0 -> 1.101.0. All direct dependencies are at
their latest stable release; `cargo outdated --root-deps-only` reports
"All dependencies are up to date".

| Crate | Before | After |
| --- | --- | --- |
| axum / axum-server | 0.7.9 / 0.7.3 | 0.8.9 / 0.9.2 |
| tower-http / tower_governor | 0.6.11 / 0.5.0 | 0.7.1 / 0.8.0 |
| utoipa | 5.5.0 | 6.0.0 |
| reqwest | 0.12.28 | 0.13.6 |
| rustls / aws-lc-rs | 0.23.49 (ring) | 0.23.49 (`aws_lc_rs` provider) / 1.20.0 added |
| aes / aes-gcm | 0.8.4 / 0.10.3 | 0.9.4 / 0.11.1 |
| base64 | 0.22.1 direct | 0.23.1 direct (0.22.1 remains transitively via `tonic`) |
| ed25519-dalek | 2.2.0 | 3.0.0 |
| hmac / sha2 / md-5 | 0.12.1 / 0.10.9 / 0.10.6 | 0.13.0 / 0.11.3 / 0.11.0 |
| rand | 0.8.8 direct | 0.10.5 direct (older versions remain transitively via `governor`/`tungstenite`/`tower_governor`) |
| thiserror / uuid | 2.0.27 / 1.30.0 | 2.0.28 / 1.30.1 |
| windows-service | 0.7.0 | 0.8.1 |
| chrono (unmaintained) | 0.4.46 | removed; migrated to maintained `time` 0.3.55 |
| rustls-pemfile (unmaintained) | 2.2.0 | removed; vendored `rumqttc` migrated to `rustls-pki-types` PEM APIs |
| rumqttc | 0.25.1 (vendored patch) | 0.25.1 (vendored patch retained; obsolete vendor `Cargo.lock` removed) |
| rusqlite / tokio / serde_json | 0.44.0 / 1.55.1 / 1.0.157 | 0.44.0 / 1.55.1 / 1.0.158 |

Remaining duplicates such as `base64 0.22.1`, `thiserror 1.0.69`, `rand 0.8.8`
and `0.9.5`, and `sha2 0.10.9` are target-specific or transitive versions
constrained by the latest upstream crates shown by `cargo tree`; the workspace
itself resolves 424 packages against the single `ruangkit-core/Cargo.lock`.

### Containers, Compose and CI

| Item | Before | After |
| --- | --- | --- |
| Core builder | `rust:1.90.0-slim-bookworm@sha256:64232e65…` | `rust:1.101.0-slim-trixie@sha256:80ef3a39…` |
| Core runtime | `distroless/cc-debian12:nonroot@sha256:9dac0a79…` (glibc) | `distroless/static-debian13:nonroot@sha256:8ce6dd87…` (static musl) |
| Mosquitto | `eclipse-mosquitto:2.0.22@sha256:81a6193a…` | `eclipse-mosquitto:2.1.4-alpine@sha256:fa12172a…` |
| Zigbee2MQTT | `koenkk/zigbee2mqtt:2.3.0@sha256:42de8c55…` | `koenkk/zigbee2mqtt:2.14.4@sha256:c8148d9f…` |
| Home Assistant (manual runtime test) | `2026.12.4` (`sha256:55013710…`) | Verified current latest stable `2026.12.4`; digest unchanged |
| CI runners | ubuntu-24.04, macos-14, windows-latest | ubuntu-26.04, ubuntu-26.04-arm, macos-26, windows-2025 |
| actions/checkout | v4 SHA `11bd7190…` | v7.0.1 `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| actions/setup-node | v4 SHA `49933ea5…` | v7.2.0 `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| actions/upload-artifact | SHA `ea165f8d…` | v7.0.2 `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| actions/download-artifact | SHA `d3f86a10…` | v8.0.2 `9000827ccba6bdab643e8b6fd33ac0654aef8333` |
| sigstore/cosign-installer | SHA `fb28c2b6…` | v4.1.4 `881c63bd87e38389154debd8331404ce7ca8a3ab` |
| actions/attest-build-provenance | SHA `db473fdd…` | v4.2.2 `4d101475d8b20a2381f78447822ac1eab6504dd8` |

Compose now builds the patched Mosquitto and Zigbee2MQTT targets locally from
the pinned upstream images instead of running unpatched third-party layers.
All workflows remain `workflow_dispatch` only; no CI, release or tag was
triggered.

## Breaking-change migrations and removals

- **Express 5 / path-to-regexp 8:** SPA fallback `app.get('*')` ->
  `app.get('/{*splat}')`; the OpenAPI route inventory test excludes the
  non-API fallback. Express 5 types now come from `@types/express` 5.
- **@types/node 26 / TypeScript 7:** `crypto.JsonWebKey` ->
  `crypto.webcrypto.JsonWebKey` in `JwksService`.
- **lucide-react 1.x:** verified all icon imports against 1.98.0; no runtime
  behavior changed.
- **Axum 0.8:** route parameters `:id` -> `{id}` across the Core REST router.
- **tower_governor 0.8:** struct literal replaced by `GovernorLayer::new`.
- **reqwest 0.13 / rustls:** obsolete `rustls-tls` feature replaced with
  `rustls-no-provider`; Core and Tuya Cloud install the non-deprecated
  `aws_lc_rs` provider once before building TLS clients. This also removes the
  reqwest 0.13 runtime panic when no process provider is configured.
- **RustCrypto major upgrades:** migrated digest/HMAC `KeyInit`/`Mac` APIs,
  AES block encryption/decryption to `Array`/`BlockCipherEncrypt`/`Decrypt`,
  AES-GCM nonce arrays, `rand` 0.10 `SysRng` + `TryRng`, and
  `ed25519-dalek` 3. `SecretStore` ciphertext format remains compatible.
- **Unmaintained crates removed:** `chrono` replaced by `time` with small RFC
  3339 millisecond-format helpers; `rustls-pemfile` removed from vendored
  `rumqttc` by using `rustls-pki-types::pem::PemObject`, preserving the
  pre-existing pinned-address security patch. The unused vendored
  `Cargo.lock` (which carried stale dev-dependency advisories) was deleted.
- **Mosquitto 2.1:** its image no longer recursively chowns bind-mounted config
  directories. Runtime scripts explicitly run Mosquitto containers as
  `1883:1883` with writable isolated broker directories, and the Compose
  Mosquitto target upgrades Alpine packages in its build stage.
- **Docker runtime hardening:** Core now builds a static musl binary (x86_64
  and aarch64 via `TARGETARCH`) and ships on Distroless
  `static-debian13:nonroot`, eliminating glibc, OpenSSL and C/C++ runtime
  packages from the shipped image. The builder installs `cmake` and
  `musl-tools`; Compose Mosquitto/Zigbee2MQTT targets upgrade Alpine packages
  at build time. Zigbee2MQTT's bundled `ws` 8.23.0 is replaced with the
  semver-compatible patched 8.23.4 inside its derived image.

## Security audits (all run locally on 2026-12-31)

| Ecosystem / target | Command | Result |
| --- | --- | --- |
| npm workspace + lockfile (prod, dev, optional) | `npm audit --json` / `npm audit --omit=dev` | **0 vulnerabilities** (all severities; 360 lock packages, 163 prod / 143 dev / 94 optional) |
| Cargo workspace (`ruangkit-core/Cargo.lock`) | `cargo audit` (cargo-audit 0.23.0; RustSec advisory-db HEAD `6aaad571bbeecb7ecc298d5f60e29ee591834288`, 1,712 advisories loaded) | **0 vulnerabilities, 0 warnings**, 424 crate dependencies |
| Built Core runtime image `ruangkit-core:local` | `trivy image --scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL ruangkit-core:local` (Trivy 0.77.0, DB refreshed 2026-12-31) | **0 findings** across all severities |
| Built Mosquitto image `ruangkit-mosquitto:2.1.4` | same Trivy command | **0 findings** |
| Built Zigbee2MQTT image `ruangkit-zigbee2mqtt:2.14.4` | same Trivy command | **0 findings** |
| Intermediate Core builder stage | sampled separately with Trivy | Not shipped: Debian build toolchain packages and cached upstream registry `Cargo.lock` files produce numerous advisories (including unfixed Debian trixie items); excluded from runtime artifact and final image acceptance |

Advisory scans are point-in-time and do not prove absence of future
vulnerabilities.

## Runtime, build and test verification

- `npm ci --no-audit --no-fund` (Node 26.15.1) succeeded from the committed
  lockfile (269 packages; no lockfile drift).
- `npm run lint`, `npm test` (76 files / 289 tests), `npm run build`,
  `npm run check:lines`, `npm run check:boundaries`, `npm run test:scripts`
  (53/53) passed under Node 26.15.1.
- Rust `cargo fmt --all --check`, `cargo clippy --locked --workspace
  --all-targets -- -D warnings`, and `cargo test --locked --workspace
  --all-targets` passed on Rust 1.101.0 (214 tests across 13 targets).
- Docker builds succeeded for default runtime, `mosquitto`, `zigbee2mqtt`;
  Compose config + `mosquitto`/`ruangkit-core` cold-start smoke passed
  (`/health` 200), and container healthcheck/CLI smoke passed.
- `npm run test:mosquitto` (pinned Mosquitto 2.1.4, randomized credentials),
  `npm run test:homeassistant` (Home Assistant 2026.12.4 + Mosquitto 2.1.4),
  and `npm run test:resource-sim` passed against the upgraded stack.

## Limitations, upstream findings and exceptions

- **Home Assistant runtime-test image:** the latest stable upstream
  `ghcr.io/home-assistant/home-assistant@sha256:55013710…` (2026.12.4) is
  retained only for the manual `test:homeassistant` workflow, not deployed by
  Compose. A full Trivy scan reports upstream findings in its Alpine OS
  packages, Python environment, bundled Go binaries and `uv` (several have no
  fixed version in the current upstream image). No secure supported upstream
  replacement exists without changing the integration test target; this is
  recorded as an upstream test-image limitation rather than suppressed. The
  repository-built runtime images contain none of those layers and scan clean.
- **Windows/macOS native packaging:** `windows-service` 0.8.1 and the Windows
  cfg paths were compiled only on Linux target checks; native Windows service
  and macOS installer lifecycles were not run locally (no cross-platform host
  or SSH). Release workflow runners were updated to current stable images but
  no workflow was manually triggered.
- **Physical devices / browser automation:** no E2E, Playwright, browser
  automation, physical Tuya/Zigbee hardware, SSH, release tag, merge to `main`
  or issue closure was performed.
- **Upstream npm warnings:** `npm ci` still emits the upstream
  `node-domexception@1.0.0` deprecation warning via `google-auth-library`, and
  npm's `allowScripts` advisory for `esbuild`; neither is a vulnerability and
  no suppression/override was added. Node 26 no longer emits the old
  `node:sqlite` ExperimentalWarning.
