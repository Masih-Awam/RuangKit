# RuangKit

> Endorsed by **Masih Awam** (`Masih-Awam/RuangKit`).

RuangKit is a smart-home cloud gateway (Node.js/TypeScript backend + React/Vite
frontend) paired with the Rust `ruangkit-core` edge gateway.

## Persistence

- **RuangKit Web backend:** Uses **PostgreSQL + TimescaleDB** as the sole production and development database (`docker-compose.dev.yml` and `docker-compose.prod.yml`), with no backend SQLite runtime fallback.
- **RuangKit Core (`ruangkit-core`):** Uses **local, file-based SQLite** for standalone edge operation, command journaling, and local IR libraries.

See [docs/local-sqlite-persistence.md](docs/local-sqlite-persistence.md) for `ruangkit-core` SQLite persistence, legacy backend migration tooling, and secret-protection requirements (`RUANGKIT_SECRET_KEY`).

## Development

### Persistent Docker Development Stack (Mandatory for Agent Sessions)

Use `docker-compose.dev.yml` (project `ruangkit-dev`) for persistent FE Vite HMR, BE `tsx watch` reload, shared `@ruangkit/contracts` watch, PostgreSQL/TimescaleDB (`ruangkit_dev_runtime_pg_data`), and automatic Cloudflare Quick Tunnel origin synchronization:

```bash
npm run dev:docker          # Start/reuse detached stack and print current HTTPS preview URL (pass --build only if Dockerfile.dev/deps change)
npm run dev:docker:status   # Show service health and current Quick Tunnel URL
npm run dev:docker:logs     # View container logs (pass service name optionally)
npm run dev:docker:restart  # Restart targeted service (default: app)
npm run dev:docker:down     # Stop containers/network while preserving DB volume
```

Prerequisites: Docker Engine + Compose v2, `.env` (copied from `.env.example` with `POSTGRES_PASSWORD` and `RUANGKIT_SECRET_KEY` set). All persistent dev services use `restart: always`; `postgres` and `app` expose no public host ports and are reached only through the Cloudflare Quick Tunnel. Production builds (`Dockerfile`, `docker-compose.prod.yml`) remain separate.

The repository is an npm workspace (`apps/web`, `apps/server`,
`packages/contracts`) plus the Cargo workspace in `ruangkit-core/`. See
[docs/modular-architecture.md](docs/modular-architecture.md) for ownership,
allowed dependency edges and affected-task planning, and
[docs/stack-modernization.md](docs/stack-modernization.md) for current stack
versions, migrations and audit evidence.

```bash
npm ci
npm run lint
npm test
npm run build
```

Focused commands (no Rust build and no unrelated component build):

```bash
npm run test:web          # Vitest web project
npm run test:server       # Vitest backend unit project
npm run test:contracts    # neutral @ruangkit/contracts project
npm run test:integration  # Node ↔ Rust binary contract (builds/finds Core once)
npm run lint:web
npm run lint:server
npm run build:web
npm run build:server
npm run check:boundaries
npm run affected -- --local --dry-run
```

Rust Cargo workspace checks (from `ruangkit-core/`):

```bash
cargo fmt --all --check
cargo check --locked --workspace --all-targets
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
cargo audit
```

Focused Rust feature checks, for example Tuya Local:

```bash
cd ruangkit-core
cargo check --locked -p rk-adapter-tuya-local
cargo test --locked -p rk-adapter-tuya-local
cargo clippy --locked -p rk-adapter-tuya-local --all-targets -- -D warnings
```

## Repository checks

The repository enforces component-local mirrored tests and an 800-line cap for
first-party hand-maintained source and test files (see `AGENTS.md`).

```bash
npm run check:lines   # dependency-free 800-line check; prints violating paths
npm run test:scripts  # boundary tests for the line-limit checker
npm run test:mosquitto # real authenticated Mosquitto runtime integration (host binary or RUANGKIT_MOSQUITTO_IMAGE)
npm run test:homeassistant # real Home Assistant MQTT discovery runtime test (requires container images)
npm run test:resource-sim # 5-device telemetry + broker outage/reconnect resource measurement
```

The line checker scans tracked/untracked first-party files via `git ls-files`
and excludes declarative data/config, lockfiles, documentation, static assets,
generated output and vendored dependencies. CI (`.github/workflows/ci.yml`)
runs the line check, checker tests, Node lint/tests, and the Rust format,
clippy, and test gates.

## Standalone Core & integrations

RuangKit Core can run independently of the Web app with local SQLite, a
generated OpenAPI/AsyncAPI contract, optional generic MQTT and optional Home
Assistant MQTT Discovery. Agents and automation scripts should start with
[ruangkit-core/AGENTS.md](ruangkit-core/AGENTS.md) for verified CLI, REST,
authentication, control, and troubleshooting workflows. See
[docs/standalone-core-architecture.md](docs/standalone-core-architecture.md),
[docs/integrations/mqtt-contract.md](docs/integrations/mqtt-contract.md), and
[docs/integrations/home-assistant.md](docs/integrations/home-assistant.md).

## Distribution, Security & Contributing

- **App container (`ruangkit-server`):** `ghcr.io/masih-awam/ruangkit-server` (built via `.github/workflows/release-server.yml`). See [docs/production-readiness-runbook.md](docs/production-readiness-runbook.md).
- **Core binaries (`ruangkit-core`):** GitHub Releases on `Masih-Awam/RuangKit` (built and signed via `.github/workflows/release-core.yml`).
- **Security:** See [SECURITY.md](SECURITY.md) for vulnerability reporting and release signature verification.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for workflow, testing, and modularity rules.

## License

RuangKit first-party code is licensed under the **Apache License, Version 2.0**.
See [LICENSE](LICENSE), [NOTICE](NOTICE), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
