# Repository instructions

These instructions apply to all first-party code and coding agents working in this repository.

## Branch and changes

- Develop on `dev`. Only merge into `main` through an approved pull request. Do not close issues without maintainer approval.
- Read relevant issues and their latest maintainer comments. Preserve existing work; do not force-push, discard another agent's changes, or bypass security/test gates.
- Keep changes small, tested, and documented. Commit and push verified checkpoints.

## Persistent Docker development stack — mandatory

- Every coding-agent development session MUST use the persistent Docker Compose development stack (`docker-compose.dev.yml`, project `ruangkit-dev`) rather than ad-hoc host `npm run dev` or standalone `cloudflared` processes.
- Before editing code in a development task, inspect the checkout/branch, Docker daemon, active Compose projects, and DB volume (`ruangkit_dev_runtime_pg_data`). Start or reuse the detached stack with `npm run dev:docker` (`./scripts/dev-up.sh`, pass `--build` only when image/dependencies change), which waits for `postgres` (`pg_isready`), `app` (`/api/ready`), and a synchronized Cloudflare Quick Tunnel URL (`/runtime/tunnel-state.json`).
- Lifecycle commands (from repository root):
  - `npm run dev:docker` — idempotent start/reuse detached (`restart: always` on `postgres`, `app`, `cloudflared`).
  - `npm run dev:docker:status` — container health and current `https://*.trycloudflare.com` preview URL.
  - `npm run dev:docker:logs` — inspect bounded container logs.
  - `npm run dev:docker:restart [service]` — restart a targeted service (default `app`).
  - `npm run dev:docker:down` — stop and remove project containers/networks only (never deletes DB volumes).
- Read-only review/research, local physical E2E, and release verification are not development sessions and must not start or mutate the stack unnecessarily.
- Leave the verified dev stack running when handing off for owner review; never run `down -v`, prune DB volumes, or publish credentials, `.env` values, or private preview URLs in public issues.

## CI execution — manual only during early development

- Keep CI, runtime integration and signing-key verification workflows `workflow_dispatch` only. Do not add automatic push, pull-request or scheduled triggers unless the maintainer explicitly requests them.
- Run focused local checks during development and the relevant full local checks before reporting completion. Start remote CI manually only when the maintainer requests it or approves a final verification run; avoid duplicate runs for every commit.
- Existing test, security and release-signing gates remain mandatory. A manually triggered CI run is not a substitute for real-device acceptance. Release-tag workflows are separate from routine CI; never create a release tag or publish without maintainer approval.

## Test organization — mandatory

Every first-party unit test must live in a dedicated **`test/` directory owned by the component it tests**. Do not place test bodies in production source files, beside production files, or in a shared repository-root test directory. Keep frontend, backend, and Rust Core suites separate.

Use the actual workspace component roots:

| Component | Production code | Test directory |
| --- | --- | --- |
| Node.js/TypeScript backend | `apps/server/src/` (including `src/server.ts` entry point) | `apps/server/test/` |
| React/TypeScript frontend | `apps/web/src/` | `apps/web/test/` |
| Shared TS contracts | `packages/contracts/src/` | `packages/contracts/test/` |
| Rust Edge Core root package | `ruangkit-core/src/` | `ruangkit-core/test/` |
| Rust workspace crates | `ruangkit-core/crates/<crate>/src/` | `ruangkit-core/crates/<crate>/test/` |

Mirror the production tree **one-to-one**, preserving path segments, casing and source filename stem. Strip only the component source root. Do not add redundant per-file folders. Examples:

```text
apps/server/src/features/auth/AuthUseCases.ts
apps/server/test/features/auth/AuthUseCases.test.ts

apps/server/src/infrastructure/SqliteDatabase.ts
apps/server/test/infrastructure/SqliteDatabase.test.ts

apps/server/src/server.ts
apps/server/test/server.test.ts

apps/web/src/features/profile/CoreInstallerCard.tsx
apps/web/test/features/profile/CoreInstallerCard.test.tsx

apps/web/src/app/useRuangKitStore.ts
apps/web/test/app/useRuangKitStore.test.ts

packages/contracts/src/standards.ts
packages/contracts/test/standards.test.ts

ruangkit-core/src/api.rs
ruangkit-core/test/api.rs

ruangkit-core/crates/rk-domain/src/domain.rs
ruangkit-core/crates/rk-domain/test/domain.rs
```

- TypeScript tests use `<source-stem>.test.ts` or `<source-stem>.test.tsx` as applicable. Rust test files use mirrored `.rs` paths within the owning crate's `test/` directory.
- Rust private-unit tests may use a minimal `#[cfg(test)]` and `#[path = "..."] mod tests;` declaration in the production module to reference the external file. Resolve paths correctly for nested modules. Keep test bodies, fixtures and test-only helpers outside production files; preserve private visibility and existing test semantics. Do not turn private APIs public solely to enable tests. For public integration tests, Cargo supports explicit `[[test]]` targets or a minimal Cargo-discovered harness pointing to files in the component test directory. Do not assume Cargo automatically discovers singular `test/`.
- Integration/contract/E2E tests are separate from unit tests, under their owning component's `test/integration/`, `test/contract/` or `test/e2e/` as applicable. Cross-component Node-to-Rust contract tests belong to the backend's suite; do not duplicate them. Keep component-specific setup, mocks, helpers and fixtures within the owning test tree (e.g. `test/fixtures/` or `test/helpers/`), never mix unrelated suites.
- Do not restructure vendored/third-party test trees, generated sources, or dependency directories. Do not change production architecture as part of test relocation.
- Update Vitest discovery, setup files, aliases/imports, TypeScript include/exclude rules, coverage exclusions, Cargo test wiring, CI workflows, package scripts and documentation whenever paths change. Production build, installer/source bundles and runtime images must not accidentally include first-party test files or test dependencies; test/CI builds must still discover every intended suite.
- Existing test moves must preserve assertions, coverage, fixtures, behavior and isolation. No deletion, duplication, skipped tests, weakened assertions, widened production visibility, or reduced coverage to satisfy layout rules. Record pre/post discovered test counts by component; account for any discrepancy.
- Maintain working root commands `npm run lint`, `npm test`, `npm run check:boundaries`, `npm run test:scripts`, `npm run check:lines` and the Rust checks (`cargo fmt --all --check`, `cargo clippy --locked --workspace --all-targets -- -D warnings`, `cargo test --locked --workspace --all-targets`). Add component-specific test commands (`test:web`, `test:server`, `test:contracts`, `test:integration`) while preserving aggregate behavior. `npm test` runs `web`, `server`, and `contracts` (excluding `integration` and `TEST_POSTGRES_URL`-gated PG tests, which run via `npm run test:integration` and `npm run test:pg`).
- For fast local feedback on focused edits, use `npm run affected:fast` (bounded parallel `--jobs 4` + `--scoped-tests` via `scripts/run-tests.mjs --related`, with conservative fallback to full project suites when `packages/contracts/`, `setup.ts`, configs, or deleted files change) or `node scripts/run-tests.mjs <project> --related <path>` / `--changed [ref]`. Always run the relevant full verification gates before final handoff.
- Every new/changed feature must add or update tests in the mirrored path under its own component. Review layout and test discovery as part of every change. Run the layout and dependency checks (`npm run check:lines`, `npm run check:boundaries`, `npm run test:scripts`); see `docs/modular-architecture.md` for ownership, allowed edges and affected-task planning.

## File size and modularity — mandatory

- Hard limit: **800 physical lines per first-party, hand-maintained source-code file**, including test code. Prefer cohesive modules of roughly 200–400 lines where practical; 800 is a ceiling, not a target. Count all lines (imports, comments and blank lines included), with no phantom extra line for a final newline. Apply after normal formatting.
- Scope: application/domain/infrastructure code, frontend components/hooks/stores/styles, Rust modules, unit/integration/E2E tests and test helpers, executable scripts and installer scripts, and hand-written SQL/DDL logic. Include code-bearing build/config files such as `vite.config.ts`, regardless of location. Typical extensions: `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.rs`, `.go`, `.py`, `.sh`, `.ps1`, `.bat`, `.cmd`, `.css`, `.scss`, `.html`, `.sql`. Apply to other first-party executable source types when introduced.
- Exempt declarative data/configuration/manifests and lockfiles (e.g. JSON, JSONL, YAML, TOML, XML, CSV, .env examples, Cargo.lock, package-lock.json), Markdown/documentation, static assets, binary files, immutable historical migrations when splitting would break migration integrity, large literal protocol/test data fixtures, mechanically generated code/artifacts and vendored third-party code/dependencies. Hand-written executable code does not become exempt merely by labeling it a fixture, config, template, generated file or moving it into an excluded directory. Do not edit upstream/generated content just to meet the cap. For an exceptional hand-maintained source file that genuinely cannot be split safely, obtain maintainer approval and record its exact path and rationale in a narrow, reviewed allowlist; no blanket exceptions.
- Split oversized modules by responsibility and feature/domain boundaries (e.g. HTTP routes vs handlers/services, device adapters, state management vs UI, CLI subcommands, protocol encoding vs transport). Extract cohesive private helpers and focused test suites, preserve public APIs/re-exports where necessary, and keep dependency direction clear. Do not create arbitrary numbered chunks, duplicate code, trivial pass-through modules, or compress/minify code, remove useful comments/blank lines, or weaken tests to meet the limit.
- Reconcile with the mandatory mirrored test layout: where source modules are split, mirror the resulting source paths in the owning component's `test/` tree. If tests for one source module still exceed 800 lines, split into descriptive behavior-specific siblings (e.g. `AuthUseCases.login.test.ts` / `AuthUseCases.registration.test.ts`, or `api.auth.rs` / `api.devices.rs` with explicit Rust module paths), preserving source stem, discovery and assertions. Avoid arbitrary numbered parts.
- Audit all tracked first-party source files and refactor existing violations in small behavior-preserving commits, including oversized tests. Coordinate with ongoing issues #1/#2; no simultaneous conflicting refactors. Preserve compatibility, security boundaries and test coverage. No new or modified in-scope file may exceed 800 lines; resolve existing violations before marking the cleanup complete.
- Implement a lightweight, cross-platform, dependency-free repository check (prefer Node.js standard library since the project already uses Node) that scans tracked first-party files, uses a documented narrow exclusion policy, reports each violating path and actual line count, and exits nonzero on violations. Wire it into a documented npm command and manual CI checks, without removing existing lint/test gates. Test boundary cases (800 passes, 801 fails, LF/CRLF, trailing newline, exclusions). Do not use a permanent baseline that silently ignores existing violations; if staged cleanup needs a temporary baseline, document and remove it before completion. Report pre/post violations and test results.
- References: [ESLint max-lines](https://eslint.org/docs/latest/rules/max-lines) (file-size guardrail concept; 800 is RuangKit policy, not an industry standard); [Rust Book: Separating Modules into Different Files](https://doc.rust-lang.org/stable/book/ch07-05-separating-modules-into-different-files.html) (modular Rust organization).
