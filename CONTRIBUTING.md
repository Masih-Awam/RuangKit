# Contributing to RuangKit

Thank you for your interest in RuangKit, endorsed by **Masih Awam**.

## License

By submitting a contribution to `Masih-Awam/RuangKit`, you agree that your
contribution is licensed under the **Apache License, Version 2.0** (see
[`LICENSE`](LICENSE), Section 5 — *Submission of Contributions*).

## Branch & PR Workflow

1. Develop on `dev` (or a feature branch targeting `dev`); `main` is updated
   only through reviewed pull requests.
2. Read [`AGENTS.md`](AGENTS.md) and [`docs/modular-architecture.md`](docs/modular-architecture.md)
   before making structural changes.
3. Keep changes focused, tested, and within the repository's **800-line**
   per-file limit for hand-maintained source and test files.
4. Place unit tests in the owning component's `test/` directory mirroring the
   production path one-to-one.
5. Never commit `.env` files, credentials, signing keys, or private
   infrastructure hostnames.

## Required Local Checks

Run the checks relevant to your changes before opening a PR:

```bash
# Node / TypeScript workspace
npm run lint
npm run check:lines
npm run check:boundaries
npm run test:scripts
npm test

# Rust Core workspace (from ruangkit-core/)
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
```

CI workflows remain manually dispatched (`workflow_dispatch`) by maintainers.
