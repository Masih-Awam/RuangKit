# Third-Party Notices & Licensing

RuangKit first-party code (`apps/server`, `apps/web`, `packages/contracts`,
`scripts`, and `ruangkit-core` including `ruangkit-core/crates/*`) is licensed
under the **Apache License, Version 2.0** (see [`LICENSE`](LICENSE) and
[`NOTICE`](NOTICE)).

Third-party dependencies and vendored code retain their respective upstream
licenses and copyright notices. Neither RuangKit nor Masih Awam relicenses
upstream dependencies.

## 1. Vendored Source Code

| Component | Upstream | Path | License | Notes |
| --- | --- | --- | --- | --- |
| `rumqttc` 0.25.1 | `https://github.com/bytebeamio/rumqtt` | `ruangkit-core/vendor/rumqttc/` | `Apache-2.0` | Modified in `Cargo.toml`, `src/lib.rs`, `src/eventloop.rs`, and `src/tls.rs` (marked in each file and in `NOTICE`). |

## 2. Node.js / npm Workspace (`ruangkit-server` & `@ruangkit/web`)

Declared in `package-lock.json` (audited after removing non-OSI `agentation`):

- **Permissive licenses:** `MIT`, `Apache-2.0`, `ISC`, `BSD-3-Clause`,
  `BSD-2-Clause`, `0BSD`, `BlueOak-1.0.0`.
- **Weak file-level copyleft (build-time CSS only):** `MPL-2.0`
  (`lightningcss` and platform packages, used at Vite/Tailwind build time and
  not shipped in the `ruangkit-server` production runtime image after
  `npm prune --omit=dev`).

For full verbatim upstream license and copyright texts for every shipped npm
dependency in `ruangkit-server` and `@ruangkit/web`, see
`THIRD_PARTY_NOTICES_APP.txt`, which is reproducibly generated during build and
release packaging via `scripts/generate-third-party-notices.mjs --target app`
and included in `/app/` of the `ruangkit-server` container image and in the
App ops bundle.

## 3. Rust Cargo Workspace (`ruangkit-core`)

Declared in `ruangkit-core/Cargo.lock` (424 resolved packages):

- **Permissive / dual-licensed crates:** `MIT`, `Apache-2.0`,
  `MIT OR Apache-2.0`, `Apache-2.0 OR MIT`, `Unicode-3.0`,
  `CDLA-Permissive-2.0` (`webpki-root-certs`), `WTFPL` (`terminfo`).
- **Multi-licensed crates used under permissive terms:**
  - `r-efi` (`MIT OR Apache-2.0 OR LGPL-2.1-or-later`) — used under `Apache-2.0` / `MIT`.
  - `termina` (`MIT OR MPL-2.0`) — used under `MIT`.

Every Core release archive (`release-core.yml`), Debian package
(`/usr/share/doc/ruangkit-core/`), and `ruangkit-server` container image
includes `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, and the generated
per-package attribution bundle (`THIRD_PARTY_NOTICES_CORE.txt` for Core
releases/packages; `THIRD_PARTY_NOTICES_APP.txt` for App image/ops bundles),
reproducibly generated via `scripts/generate-third-party-notices.mjs`.

## 4. Container Base Images & Optional Sidecars

Container images reference upstream base images and sidecars subject to their
own upstream licenses (not included in first-party source):

- `node:26-alpine` (`Dockerfile`) — Node.js + Alpine Linux packages (`postgresql17-client`, etc.)
- `gcr.io/distroless/static-debian13:nonroot` (`ruangkit-core/Dockerfile`)
- `timescale/timescaledb:2.18.2-pg17` (`docker-compose.prod.yml`)
- `eclipse-mosquitto:2.1.4-alpine` and `koenkk/zigbee2mqtt:2.14.4` (`ruangkit-core/docker-compose.yml`)
