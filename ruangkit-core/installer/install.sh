#!/usr/bin/env sh
# RuangKitCore Cross-Platform Native Installer (Linux & macOS, Zero Docker)
# Installs `ruangkit-core`, initializes native data directory + .env (0600),
# and launches the interactive TUI (`ruangkit-core tui`) where you can manage
# Mosquitto, Zigbee2MQTT, Cloudflared, OS background service, and self-updates.

set -eu

DEFAULT_CLOUD_URL="__RUANGKIT_CLOUD_URL__"
DEFAULT_CLOUD_MQTT_URL="__RUANGKIT_CLOUD_MQTT_URL__"

RUANGKIT_CLOUD_URL="${RUANGKIT_CLOUD_URL:-$DEFAULT_CLOUD_URL}"
RUANGKIT_CLOUD_MQTT_URL="${RUANGKIT_CLOUD_MQTT_URL:-$DEFAULT_CLOUD_MQTT_URL}"
RUANGKIT_NO_TUI="${RUANGKIT_NO_TUI:-0}"
WITH_SERVICE=0
WITH_MOSQUITTO=0
WITH_Z2M=0

while [ $# -gt 0 ]; do
  case "$1" in
    --cloud-url)
      RUANGKIT_CLOUD_URL="$2"
      shift 2
      ;;
    --cloud-mqtt)
      RUANGKIT_CLOUD_MQTT_URL="$2"
      shift 2
      ;;
    --no-tui)
      RUANGKIT_NO_TUI=1
      shift
      ;;
    --service|--with-service)
      WITH_SERVICE=1
      shift
      ;;
    --mosquitto|--with-mosquitto)
      WITH_MOSQUITTO=1
      shift
      ;;
    --zigbee2mqtt|--with-z2m)
      WITH_Z2M=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
RuangKitCore Native Installer (Linux & macOS, Zero Docker)

Usage:
  sh install.sh [--cloud-url URL] [--cloud-mqtt MQTTS_URL] [--service] [--mosquitto] [--zigbee2mqtt] [--no-tui]
EOF
      exit 0
      ;;
    *)
      shift
      ;;
  esac
done

log()  { printf "\033[1;34m[RuangKitCore]\033[0m %s\n" "$1"; }
ok()   { printf "\033[1;32m[OK]\033[0m %s\n" "$1"; }
warn() { printf "\033[1;33m[WARN]\033[0m %s\n" "$1"; }
fail() { printf "\033[1;31m[ERROR]\033[0m %s\n" "$1" >&2; exit 1; }

if [ "$RUANGKIT_CLOUD_URL" = "__RUANGKIT_CLOUD_URL__" ] || [ -z "$RUANGKIT_CLOUD_URL" ]; then
  fail "RUANGKIT_CLOUD_URL is not set. Pass --cloud-url https://your-ruangkit-cloud"
fi
if [ "$RUANGKIT_CLOUD_MQTT_URL" = "__RUANGKIT_CLOUD_MQTT_URL__" ]; then
  RUANGKIT_CLOUD_MQTT_URL=""
fi
RUANGKIT_CLOUD_URL="${RUANGKIT_CLOUD_URL%/}"

RAW_OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$RAW_OS" in
  linux)  OS="linux" ;;
  darwin) OS="darwin" ;;
  *)      fail "Unsupported Unix OS: $RAW_OS (use install.ps1 on Windows)" ;;
esac

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64)   ARCH="amd64" ;;
  aarch64|arm64)  ARCH="arm64" ;;
  *)              fail "Unsupported CPU architecture: $RAW_ARCH" ;;
esac

if command -v curl >/dev/null 2>&1; then
  DOWNLOADER="curl"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOADER="wget"
else
  fail "Neither curl nor wget is installed. Please install curl first."
fi

fetch_to() {
  URL="$1"
  DEST="$2"
  if [ "$DOWNLOADER" = "curl" ]; then
    curl -fsSL "$URL" -o "$DEST"
  else
    wget -qO "$DEST" "$URL"
  fi
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo ""
  fi
}

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t ruangkit-core)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

log "Installing RuangKitCore native (${OS}/${ARCH}, zero Docker) from ${RUANGKIT_CLOUD_URL}"

ASSET_NAME="ruangkit-core-${OS}-${ARCH}"
MANIFEST_FILE="${TMP_DIR}/manifest.json"
STAGED_BIN="${TMP_DIR}/ruangkit-core"
EXPECTED_SHA=""

if fetch_to "${RUANGKIT_CLOUD_URL}/api/installer/core/manifest" "$MANIFEST_FILE" 2>/dev/null; then
  # Extract sha256 for this asset if present in manifest JSON
  EXPECTED_SHA="$(tr '\n' ' ' < "$MANIFEST_FILE" | sed -n "s/.*\"filename\"[[:space:]]*:[[:space:]]*\"${ASSET_NAME}\"[^}]*\"sha256\"[[:space:]]*:[[:space:]]*\"\([a-fA-F0-9]*\)\".*/\1/p")"
fi

BINARY_OK=0
log "Checking for prebuilt binary (${ASSET_NAME})..."
if fetch_to "${RUANGKIT_CLOUD_URL}/api/installer/core/binary/${ASSET_NAME}" "$STAGED_BIN" 2>/dev/null; then
  if [ -s "$STAGED_BIN" ]; then
    if [ -n "$EXPECTED_SHA" ]; then
      GOT_SHA="$(sha256_file "$STAGED_BIN")"
      if [ -n "$GOT_SHA" ] && [ "$GOT_SHA" != "$EXPECTED_SHA" ]; then
        fail "SHA-256 mismatch for ${ASSET_NAME} (got ${GOT_SHA}, want ${EXPECTED_SHA})"
      fi
      ok "Verified SHA-256 checksum for ${ASSET_NAME}"
    fi
    chmod 0755 "$STAGED_BIN"
    BINARY_OK=1
  fi
fi

if [ "$BINARY_OK" -eq 0 ]; then
  warn "Prebuilt binary not hosted yet — downloading source bundle and compiling locally (CGO_ENABLED=0)..."
  if ! command -v go >/dev/null 2>&1; then
    printf "\n"
    fail "Go 1.22+ is required when no prebuilt binary is hosted. Install Go:\n  macOS:  brew install go\n  Linux:  sudo apt-get install -y golang-go   (or https://go.dev/dl/)\nThen re-run this installer."
  fi
  BUNDLE_FILE="${TMP_DIR}/ruangkit-core.tar.gz"
  fetch_to "${RUANGKIT_CLOUD_URL}/api/installer/core/bundle?format=tar.gz" "$BUNDLE_FILE" \
    || fail "Failed to download RuangKitCore bundle from ${RUANGKIT_CLOUD_URL}"
  mkdir -p "${TMP_DIR}/src"
  tar -xzf "$BUNDLE_FILE" -C "${TMP_DIR}/src"
  BUILD_DIR="${TMP_DIR}/src"
  if [ -f "${TMP_DIR}/src/ruangkit-core/go.mod" ]; then
    BUILD_DIR="${TMP_DIR}/src/ruangkit-core"
  fi
  log "Compiling native single binary with Go (CGO_ENABLED=0)..."
  (
    cd "$BUILD_DIR"
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$STAGED_BIN" ./cmd/ruangkit-core
  )
  chmod 0755 "$STAGED_BIN"
  ok "Compiled native binary successfully"
fi

if [ "$(id -u)" -eq 0 ]; then
  BIN_DIR="/usr/local/bin"
else
  BIN_DIR="${HOME}/.local/bin"
fi
mkdir -p "$BIN_DIR"
TARGET_BIN="${BIN_DIR}/ruangkit-core"

mv -f "$STAGED_BIN" "$TARGET_BIN"
chmod 0755 "$TARGET_BIN"
ok "Installed binary to ${TARGET_BIN}"

# Ensure BIN_DIR is on PATH for future shells
case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    export PATH="${BIN_DIR}:${PATH}"
    EXPORT_LINE="export PATH=\"${BIN_DIR}:\$PATH\""
    for PROFILE in "${HOME}/.zshrc" "${HOME}/.bashrc" "${HOME}/.profile"; do
      if [ -f "$PROFILE" ] && ! grep -Fq "$BIN_DIR" "$PROFILE" 2>/dev/null; then
        printf "\n# Added by RuangKitCore installer\n%s\n" "$EXPORT_LINE" >> "$PROFILE"
      fi
    done
    ;;
esac

# Run native setup to initialize ~/.local/share/ruangkit-core (or ~/Library/Application Support/RuangKitCore) + .env
set -- setup --cloud-url "$RUANGKIT_CLOUD_URL"
if [ -n "$RUANGKIT_CLOUD_MQTT_URL" ]; then
  set -- "$@" --cloud-mqtt "$RUANGKIT_CLOUD_MQTT_URL"
fi
if [ "$WITH_SERVICE" -eq 1 ]; then
  set -- "$@" --service
fi
if [ "$WITH_MOSQUITTO" -eq 1 ]; then
  set -- "$@" --mosquitto
fi
if [ "$WITH_Z2M" -eq 1 ]; then
  set -- "$@" --zigbee2mqtt
fi

"$TARGET_BIN" "$@"

if [ "$RUANGKIT_NO_TUI" = "1" ]; then
  ok "Setup complete. Run 'ruangkit-core tui' anytime to open the interactive TUI."
  exit 0
fi

log "Launching interactive TUI (Tab [6] installs Mosquitto, Zigbee2MQTT, OS service & updates)..."
if [ -t 0 ] && [ -t 1 ]; then
  exec "$TARGET_BIN" tui
elif [ -r /dev/tty ]; then
  exec "$TARGET_BIN" tui </dev/tty >/dev/tty 2>&1
else
  ok "Non-interactive terminal detected. Run 'ruangkit-core tui' to open the TUI."
fi
