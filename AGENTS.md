# Repository instructions

These instructions apply to all first-party code and coding agents working in this repository.

## Branch and changes

- Develop on `dev`. Only merge into `main` through an approved pull request. Do not close issues without maintainer approval.
- Read relevant issues and their latest maintainer comments. Preserve existing work; do not force-push, discard another agent's changes, or bypass security/test gates.
- Keep changes small, tested, and documented. Commit and push verified checkpoints.

## CI execution — manual only during early development

- Keep CI, runtime integration and signing-key verification workflows `workflow_dispatch` only. Do not add automatic push, pull-request or scheduled triggers unless the maintainer explicitly requests them.
- Run focused local checks during development and the relevant full local checks before reporting completion. Start remote CI manually only when the maintainer requests it or approves a final verification run; avoid duplicate runs for every commit.
- Existing test, security and release-signing gates remain mandatory. A manually triggered CI run is not a substitute for real-device acceptance. Release-tag workflows are separate from routine CI; never create a release tag or publish without maintainer approval.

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

## File size and modularity — mandatory

- Hard limit: **800 physical lines per first-party, hand-maintained source-code file**, including test code. Prefer cohesive modules of roughly 200–400 lines where practical; 800 is a ceiling, not a target. Count all lines (imports, comments and blank lines included), with no phantom extra line for a final newline. Apply after normal formatting.
- Scope: application/domain/infrastructure code, frontend components/hooks/stores/styles, Rust modules, unit/integration/E2E tests and test helpers, executable scripts and installer scripts, and hand-written SQL/DDL logic. Include code-bearing build/config files such as `vite.config.ts`, regardless of location. Typical extensions: `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.rs`, `.go`, `.py`, `.sh`, `.ps1`, `.bat`, `.cmd`, `.css`, `.scss`, `.html`, `.sql`. Apply to other first-party executable source types when introduced.
- Exempt declarative data/configuration/manifests and lockfiles (e.g. JSON, JSONL, YAML, TOML, XML, CSV, .env examples, Cargo.lock, package-lock.json), Markdown/documentation, static assets, binary files, immutable historical migrations when splitting would break migration integrity, large literal protocol/test data fixtures, mechanically generated code/artifacts and vendored third-party code/dependencies. Hand-written executable code does not become exempt merely by labeling it a fixture, config, template, generated file or moving it into an excluded directory. Do not edit upstream/generated content just to meet the cap. For an exceptional hand-maintained source file that genuinely cannot be split safely, obtain maintainer approval and record its exact path and rationale in a narrow, reviewed allowlist; no blanket exceptions.
- Split oversized modules by responsibility and feature/domain boundaries (e.g. HTTP routes vs handlers/services, device adapters, state management vs UI, CLI subcommands, protocol encoding vs transport). Extract cohesive private helpers and focused test suites, preserve public APIs/re-exports where necessary, and keep dependency direction clear. Do not create arbitrary numbered chunks, duplicate code, trivial pass-through modules, or compress/minify code, remove useful comments/blank lines, or weaken tests to meet the limit.
- Reconcile with the mandatory mirrored test layout: where source modules are split, mirror the resulting source paths in the owning component's `test/` tree. If tests for one source module still exceed 800 lines, split into descriptive behavior-specific siblings (e.g. `AuthUseCases.login.test.ts` / `AuthUseCases.registration.test.ts`, or `api.auth.rs` / `api.devices.rs` with explicit Rust module paths), preserving source stem, discovery and assertions. Avoid arbitrary numbered parts.
- Audit all tracked first-party source files and refactor existing violations in small behavior-preserving commits, including oversized tests. Coordinate with ongoing issues #1/#2; no simultaneous conflicting refactors. Preserve compatibility, security boundaries and test coverage. No new or modified in-scope file may exceed 800 lines; resolve existing violations before marking the cleanup complete.
- Implement a lightweight, cross-platform, dependency-free repository check (prefer Node.js standard library since the project already uses Node) that scans tracked first-party files, uses a documented narrow exclusion policy, reports each violating path and actual line count, and exits nonzero on violations. Wire it into a documented npm command and manual CI checks, without removing existing lint/test gates. Test boundary cases (800 passes, 801 fails, LF/CRLF, trailing newline, exclusions). Do not use a permanent baseline that silently ignores existing violations; if staged cleanup needs a temporary baseline, document and remove it before completion. Report pre/post violations and test results.
- References: [ESLint max-lines](https://eslint.org/docs/latest/rules/max-lines) (file-size guardrail concept; 800 is RuangKit policy, not an industry standard); [Rust Book: Separating Modules into Different Files](https://doc.rust-lang.org/stable/book/ch07-05-separating-modules-into-different-files.html) (modular Rust organization).
