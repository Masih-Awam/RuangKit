#!/usr/bin/env sh
# Build Cargo release binaries and Debian packages, then sign SHA256SUMS.
# Cross targets need `cross` (preferred) or a configured native Rust linker.
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
CORE_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
DIST_DIR="${CORE_DIR}/dist"
CARGO_TOML="${CORE_DIR}/Cargo.toml"

command -v cargo >/dev/null 2>&1 || { echo "cargo is required" >&2; exit 1; }
command -v rustup >/dev/null 2>&1 || { echo "rustup is required to install Rust target libraries" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "node is required to sign SHA256SUMS" >&2; exit 1; }
command -v dpkg-deb >/dev/null 2>&1 || { echo "dpkg-deb is required to package Debian assets" >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required to create and verify SHA256SUMS" >&2; exit 1; }
[ -n "${CORE_SIGNING_KEY:-}" ] || { echo "CORE_SIGNING_KEY must contain the base64 Ed25519 32-byte seed" >&2; exit 1; }
VERSION="$(sed -n 's/^version = "\([0-9][0-9.]*\)"$/\1/p' "$CARGO_TOML" | head -n 1)"
[ -n "$VERSION" ] || { echo "Could not read package version from Cargo.toml" >&2; exit 1; }
RELEASE_TAG="v${VERSION}"
printf '%s\n' "$RELEASE_TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' \
  || { echo "Cargo version cannot be represented as a validated vX.Y.Z release tag" >&2; exit 1; }

CORE_SIGNING_PUBLIC_KEY="$(CORE_SIGNING_KEY="$CORE_SIGNING_KEY" node <<'NODE'
const c = require('node:crypto');
const seed = Buffer.from(process.env.CORE_SIGNING_KEY, 'base64');
if (seed.length !== 32) throw new Error('CORE_SIGNING_KEY must decode to exactly 32 bytes');
const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
const privateKey = c.createPrivateKey({ key: Buffer.concat([prefix, seed]), format: 'der', type: 'pkcs8' });
const publicDer = c.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
process.stdout.write(publicDer.subarray(publicDer.length - 32).toString('base64'));
NODE
)"
SH_KEY="$(sed -n 's/^CORE_SIGNING_PUBLIC_KEY_B64="\([^"]*\)"$/\1/p' "${SCRIPT_DIR}/install.sh")"
PS_KEY="$(sed -n 's/^\$CoreSigningPublicKeyB64 = "\([^"]*\)"$/\1/p' "${SCRIPT_DIR}/install.ps1")"
[ "$CORE_SIGNING_PUBLIC_KEY" = "$SH_KEY" ] && [ "$CORE_SIGNING_PUBLIC_KEY" = "$PS_KEY" ] \
  || { echo "CORE_SIGNING_KEY does not match both pinned installer public keys" >&2; exit 1; }
export CORE_SIGNING_PUBLIC_KEY

mkdir -p "$DIST_DIR"
export DIST_DIR
# Remove obsolete Go outputs and previous manifests so they cannot be signed accidentally.
rm -f "$DIST_DIR"/ruangkit-core-* "$DIST_DIR"/ruangkit-core_*.deb \
  "$DIST_DIR"/SHA256SUMS "$DIST_DIR"/SHA256SUMS.sig
printf '%s\n' "$RELEASE_TAG" > "$DIST_DIR/VERSION"
[ "$(cat "$DIST_DIR/VERSION")" = "$RELEASE_TAG" ] \
  || { echo "VERSION release tag fixture did not round-trip exactly" >&2; exit 1; }

build_target() {
  OS="$1" ARCH="$2" TARGET="$3"
  rustup target add "$TARGET"
  if command -v cross >/dev/null 2>&1; then
    cross build --locked --release --manifest-path "$CARGO_TOML" --target "$TARGET" --bin ruangkit-core
  else
    cargo build --locked --release --manifest-path "$CARGO_TOML" --target "$TARGET" --bin ruangkit-core
  fi
  EXT=""
  [ "$OS" != windows ] || EXT=".exe"
  install -m 0755 "${CORE_DIR}/target/${TARGET}/release/ruangkit-core${EXT}" \
    "${DIST_DIR}/ruangkit-core-${OS}-${ARCH}${EXT}"
}

build_target linux amd64 x86_64-unknown-linux-musl
build_target linux arm64 aarch64-unknown-linux-musl
build_target darwin amd64 x86_64-apple-darwin
build_target darwin arm64 aarch64-apple-darwin
build_target windows amd64 x86_64-pc-windows-gnu
build_target windows arm64 aarch64-pc-windows-gnullvm

TMP_DEB="$(mktemp -d)"
trap 'rm -rf "$TMP_DEB"' EXIT INT TERM
for ARCH in amd64 arm64; do
  PKG_ROOT="${TMP_DEB}/pkg-${ARCH}"
  mkdir -p "${PKG_ROOT}/DEBIAN" "${PKG_ROOT}/usr/bin"
  install -m 0755 "${DIST_DIR}/ruangkit-core-linux-${ARCH}" "${PKG_ROOT}/usr/bin/ruangkit-core"
  cat > "${PKG_ROOT}/DEBIAN/control" <<EOF
Package: ruangkit-core
Version: ${VERSION}
Architecture: ${ARCH}
Maintainer: RuangKit maintainers
Description: RuangKit Rust edge IoT core
EOF
  dpkg-deb --build --root-owner-group "$PKG_ROOT" "${DIST_DIR}/ruangkit-core_${VERSION}_${ARCH}.deb" >/dev/null
done

(cd "$DIST_DIR" && sha256sum VERSION ruangkit-core-* ruangkit-core_*.deb > SHA256SUMS)
CORE_SIGNING_KEY="$CORE_SIGNING_KEY" node <<'NODE'
const c = require('node:crypto');
const fs = require('node:fs');
const seed = Buffer.from(process.env.CORE_SIGNING_KEY, 'base64');
const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
const key = c.createPrivateKey({ key: Buffer.concat([prefix, seed]), format: 'der', type: 'pkcs8' });
const sums = fs.readFileSync(`${process.env.DIST_DIR}/SHA256SUMS`);
const signature = c.sign(null, sums, key);
const publicDer = c.createPublicKey(key).export({ format: 'der', type: 'spki' });
if (!c.verify(null, sums, c.createPublicKey({ key: publicDer, format: 'der', type: 'spki' }), signature)) {
  throw new Error('SHA256SUMS signature self-verification failed');
}
fs.writeFileSync(`${process.env.DIST_DIR}/SHA256SUMS.sig`, signature.toString('base64') + '\n', { mode: 0o600 });
NODE
(cd "$DIST_DIR" && sha256sum --check SHA256SUMS)
echo "Built and signed Rust artifacts for v${VERSION} in ${DIST_DIR}."
