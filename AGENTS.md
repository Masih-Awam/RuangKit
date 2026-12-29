# Repository instructions

These instructions apply to all first-party code and coding agents working in this repository.

## Branch and changes

- Develop on `dev`. Only merge into `main` through an approved pull request. Do not close issues without maintainer approval.
- Read relevant issues and their latest maintainer comments. Preserve existing work; do not force-push, discard another agent's changes, or bypass security/test gates.
- Keep changes small, tested, and documented. Commit and push verified checkpoints.

## Test organization — mandatory

Every first-party unit test must live in a dedicated **`test/` directory owned by the component it tests**. Do not place test bodies in production source files, beside production files, or in a shared repository-root test directory. Keep frontend, backend, and Rust Core suites separate.

Use the actual existing component roots (do not rename production directories just to move tests):

| Component | Production code | Test directory |
| --- | --- | --- |
| Node.js/TypeScript backend | `server/` (including root `server.ts` entry point) | `server/test/` |
| React/TypeScript frontend | `src/` | `src/test/` |
| Rust Edge Core | `ruangkit-core/src/` | `ruangkit-core/test/` |

Mirror the production tree **one-to-one**, preserving path segments, casing and source filename stem. Strip only the component source root. Do not add redundant per-file folders. Examples:

```text
server/application/AuthUseCases.ts
server/test/application/AuthUseCases.test.ts

server/infrastructure/SqliteDatabase.ts
server/test/infrastructure/SqliteDatabase.test.ts

server.ts
server/test/server.test.ts

src/components/settings/CoreInstallerCard.tsx
src/test/components/settings/CoreInstallerCard.test.tsx

src/store/useRuangKitStore.ts
src/test/store/useRuangKitStore.test.ts

ruangkit-core/src/api.rs
ruangkit-core/test/api.rs

ruangkit-core/src/adapters/zigbee/driver.rs
ruangkit-core/test/adapters/zigbee/driver.rs
```

- TypeScript tests use `<source-stem>.test.ts` or `<source-stem>.test.tsx` as applicable. Rust test files use mirrored `.rs` paths within `ruangkit-core/test/`.
- Rust private-unit tests may use a minimal `#[cfg(test)]` and `#[path = "..."] mod tests;` declaration in the production module to reference the external file. Resolve paths correctly for nested modules. Keep test bodies, fixtures and test-only helpers outside production files; preserve private visibility and existing test semantics. Do not turn private APIs public solely to enable tests. For public integration tests, Cargo supports explicit `[[test]]` targets or a minimal Cargo-discovered harness pointing to files in the component test directory. Do not assume Cargo automatically discovers singular `test/`.
- Integration/contract/E2E tests are separate from unit tests, under their owning component's `test/integration/`, `test/contract/` or `test/e2e/` as applicable. Cross-component Node-to-Rust contract tests belong to the backend's suite; do not duplicate them. Keep component-specific setup, mocks, helpers and fixtures within the owning test tree (e.g. `test/fixtures/` or `test/helpers/`), never mix unrelated suites.
- Do not restructure vendored/third-party test trees, generated sources, or dependency directories. Do not change production architecture as part of test relocation.
- Update Vitest discovery, setup files, aliases/imports, TypeScript include/exclude rules, coverage exclusions, Cargo test wiring, CI workflows, package scripts and documentation whenever paths change. Production build, installer/source bundles and runtime images must not accidentally include first-party test files or test dependencies; test/CI builds must still discover every intended suite.
- Existing test moves must preserve assertions, coverage, fixtures, behavior and isolation. No deletion, duplication, skipped tests, weakened assertions, widened production visibility, or reduced coverage to satisfy layout rules. Record pre/post discovered test counts by component; account for any discrepancy.
- Maintain working root commands `npm run lint`, `npm test` and the existing Rust checks (`cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --all-targets`). Add component-specific test commands if useful, while preserving aggregate behavior.
- Every new/changed feature must add or update tests in the mirrored path under its own component. Review layout and test discovery as part of every change. A lightweight first-party layout check is encouraged to prevent regression; do not add unnecessary dependencies.

