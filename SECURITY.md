# Security Policy

## Reporting a Vulnerability

**Do not open a public GitHub issue or pull request for security vulnerabilities,
secrets, or sensitive infrastructure details.**

Report suspected vulnerabilities privately to the repository maintainers via
GitHub Security Advisories (Private Vulnerability Reporting) on
`Masih-Awam/RuangKit` when enabled, or contact the repository owner directly.

Please include:
- Affected component (`ruangkit-server`, `ruangkit-web`, or `ruangkit-core`) and commit SHA or release tag
- Clear reproduction steps or proof-of-concept
- Impact assessment (auth bypass, SSRF, secret exposure, privilege escalation, etc.)

## Release Verification & Trust Root

- `ruangkit-core` releases publish `SHA256SUMS`, `SHA256SUMS.sig` (Ed25519),
  `SHA256SUMS.cosign.bundle`, and GitHub build provenance attestations.
- The Ed25519 public key (`CORE_SIGNING_PUBLIC_KEY_B64`) is pinned directly in
  `ruangkit-core/installer/install.sh` and `ruangkit-core/installer/install.ps1`
  and embedded at build time in `ruangkit-core`.
- `ruangkit-server` container images are published to
  `ghcr.io/masih-awam/ruangkit-server` with immutable SemVer and `sha-<commit>` tags.

## Supported Versions

Only the latest reviewed `main` baseline and published releases from
`Masih-Awam/RuangKit` are supported.
