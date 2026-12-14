#!/usr/bin/env sh
# Cross-compiles zero-CGO RuangKitCore release binaries for Linux, macOS, and Windows
# and builds Debian/Ubuntu/Raspberry Pi .deb packages into ruangkit-core/dist/.

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
CORE_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
DIST_DIR="${CORE_DIR}/dist"

VERSION="$(sed -n 's/.*CoreVersion[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "${CORE_DIR}/internal/domain/models.go" | head -n 1)"
VERSION="${VERSION:-1.3.0}"

mkdir -p "$DIST_DIR"
rm -f "${DIST_DIR}/SHA256SUMS" "${DIST_DIR}"/*.deb

TARGETS="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"

echo "Building RuangKitCore v${VERSION} static binaries (CGO_ENABLED=0) into ${DIST_DIR}..."
cd "$CORE_DIR"

for target in $TARGETS; do
  GOOS="${target%/*}"
  GOARCH="${target#*/}"
  EXT=""
  if [ "$GOOS" = "windows" ]; then
    EXT=".exe"
  fi
  OUT="${DIST_DIR}/ruangkit-core-${GOOS}-${GOARCH}${EXT}"
  echo "  -> ${GOOS}/${GOARCH} (${OUT})"
  CGO_ENABLED=0 GOOS="$GOOS" GOARCH="$GOARCH" go build -trimpath -ldflags="-s -w" -o "$OUT" ./cmd/ruangkit-core
done

if command -v dpkg-deb >/dev/null 2>&1; then
  echo "Packaging Debian/Ubuntu/Raspberry Pi .deb installers..."
  TMP_DEB="$(mktemp -d)"
  trap 'rm -rf "$TMP_DEB"' EXIT INT TERM
  for ARCH in amd64 arm64; do
    PKG_ROOT="${TMP_DEB}/pkg-${ARCH}"
    mkdir -p "${PKG_ROOT}/DEBIAN" "${PKG_ROOT}/usr/bin" "${PKG_ROOT}/usr/share/applications"
    cp "${DIST_DIR}/ruangkit-core-linux-${ARCH}" "${PKG_ROOT}/usr/bin/ruangkit-core"
    chmod 0755 "${PKG_ROOT}/usr/bin/ruangkit-core"

    cat > "${PKG_ROOT}/usr/share/applications/ruangkit-core.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=RuangKitCore
Comment=RuangKitCore Edge IoT Gateway & Addon TUI
Exec=/usr/bin/ruangkit-core tui
Terminal=true
Categories=Utility;Network;
EOF
    chmod 0644 "${PKG_ROOT}/usr/share/applications/ruangkit-core.desktop"

    cat > "${PKG_ROOT}/DEBIAN/control" <<EOF
Package: ruangkit-core
Version: ${VERSION}
Section: net
Priority: optional
Architecture: ${ARCH}
Maintainer: RuangKit <support@ruangkit.io>
Description: RuangKitCore Native Edge IoT Gateway & TUI (Zero Docker)
 Headless Dual-MQTT, Tuya Local/Cloud, and native Zigbee2MQTT/Mosquitto
 edge controller with interactive Terminal UI (ruangkit-core tui).
EOF
    chmod 0644 "${PKG_ROOT}/DEBIAN/control"

    DEB_OUT="${DIST_DIR}/ruangkit-core_${VERSION}_${ARCH}.deb"
    dpkg-deb --build --root-owner-group "$PKG_ROOT" "$DEB_OUT" >/dev/null
    echo "  -> ${DEB_OUT}"
  done
fi

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$DIST_DIR" && sha256sum ruangkit-core-* ruangkit-core_*.deb 2>/dev/null > SHA256SUMS || sha256sum ruangkit-core-* > SHA256SUMS)
elif command -v shasum >/dev/null 2>&1; then
  (cd "$DIST_DIR" && shasum -a 256 ruangkit-core-* ruangkit-core_*.deb 2>/dev/null > SHA256SUMS || shasum -a 256 ruangkit-core-* > SHA256SUMS)
fi

echo "Done! Artifacts ready in ${DIST_DIR}:"
ls -lh "$DIST_DIR"
