# RuangKit

RuangKit is a smart-home cloud gateway (Node.js/TypeScript backend + React/Vite
frontend) paired with the Rust `ruangkit-core` edge gateway.

## Persistence

Both the backend and `ruangkit-core` use **local, file-based SQLite only**.
There is no cloud SQLite synchronization, automatic restore, or replacement
managed database service. See
[docs/local-sqlite-persistence.md](docs/local-sqlite-persistence.md) for:

- single-instance and persistent-storage deployment requirements,
- safe migration from legacy GCS SQLite snapshots,
- local backup and restore procedures, and
- secret-protection requirements (`RUANGKIT_SECRET_KEY`).

## Development

```bash
npm ci
npm run lint
npm test
```

Rust edge gateway checks:

```bash
cd ruangkit-core
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets
cargo audit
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
