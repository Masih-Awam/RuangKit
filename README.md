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
