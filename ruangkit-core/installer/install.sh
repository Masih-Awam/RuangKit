#!/usr/bin/env sh
# RuangKitCore Cross-Platform Native Installer (Linux & macOS, Zero Docker)
# Installs `ruangkit-core`, initializes native data directory + .env (0600),
# and launches the interactive TUI (`ruangkit-core tui`) where you can manage
# Mosquitto, Zigbee2MQTT, Cloudflared, OS background service, and self-updates.

set -eu

DEFAULT_CLOUD_URL="__RUANGKIT_CLOUD_URL__"
DEFAULT_CLOUD_MQTT_URL="__RUANGKIT_CLOUD_MQTT_URL__"
# This raw 32-byte Ed25519 public key is pinned by a trusted source change.
# It is intentionally never fetched from the release being verified.
CORE_SIGNING_PUBLIC_KEY_B64="PJ1EilHdo7NQsCjAYbk72h/JhonKLWDEY6GJAD8z/i0="

RUANGKIT_CLOUD_URL="${RUANGKIT_CLOUD_URL:-$DEFAULT_CLOUD_URL}"
RUANGKIT_CLOUD_MQTT_URL="${RUANGKIT_CLOUD_MQTT_URL:-$DEFAULT_CLOUD_MQTT_URL}"
RUANGKIT_CORE_VERSION="${RUANGKIT_CORE_VERSION:-}"
RUANGKIT_NO_TUI="${RUANGKIT_NO_TUI:-0}"
WITH_SERVICE=0
WITH_MOSQUITTO=0
WITH_Z2M=0
BUILD_FROM_SOURCE=0

log()  { printf "\033[1;34m[RuangKitCore]\033[0m %s\n" "$1"; }
ok()   { printf "\033[1;32m[OK]\033[0m %s\n" "$1"; }
warn() { printf "\033[1;33m[WARN]\033[0m %s\n" "$1"; }
fail() { printf "\033[1;31m[ERROR]\033[0m %s\n" "$1" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --cloud-url)
      [ "$#" -ge 2 ] || fail "--cloud-url requires a value."
      RUANGKIT_CLOUD_URL="$2"
      shift 2
      ;;
    --cloud-mqtt)
      [ "$#" -ge 2 ] || fail "--cloud-mqtt requires a value."
      RUANGKIT_CLOUD_MQTT_URL="$2"
      shift 2
      ;;
    --asset-url)
      [ "$#" -ge 2 ] || fail "--asset-url requires a value."
      fail "Custom asset URLs are no longer supported; releases use versioned GitHub Releases assets."
      ;;
    --build-from-source)
      BUILD_FROM_SOURCE=1
      shift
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
  sh install.sh [--cloud-url URL] [--cloud-mqtt MQTTS_URL]
                [--version vX.Y.Z]
                [--service] [--mosquitto] [--zigbee2mqtt] [--no-tui]
                [--build-from-source]

Remote installs require HTTPS, a valid Ed25519-signed SHA256SUMS file, and a matching binary checksum.
When --version is omitted, python3 is required to parse the GitHub Releases API response.
--build-from-source is an explicit developer-only local Cargo build and does not bypass remote verification.
EOF
      exit 0
      ;;
    --version)
      [ "$#" -ge 2 ] || fail "--version requires a value."
      RUANGKIT_CORE_VERSION="$2"
      shift 2
      ;;
    *)
      fail "Unknown installer argument: $1"
      ;;
  esac
done

case "$RUANGKIT_CLOUD_URL" in
  __RUANGKIT_*) RUANGKIT_CLOUD_URL="" ;;
esac
case "$RUANGKIT_CLOUD_MQTT_URL" in
  __RUANGKIT_*) RUANGKIT_CLOUD_MQTT_URL="" ;;
esac
RUANGKIT_CLOUD_URL="${RUANGKIT_CLOUD_URL%/}"

LOCAL_BUILD_DIR=""
if [ "$BUILD_FROM_SOURCE" -eq 1 ]; then
  for CANDIDATE in "$(pwd)" "$(pwd)/ruangkit-core"; do
    if [ -f "${CANDIDATE}/Cargo.toml" ]; then
      LOCAL_BUILD_DIR="$CANDIDATE"
      break
    fi
  done
  [ -n "$LOCAL_BUILD_DIR" ] || fail "--build-from-source requires a local ruangkit-core/Cargo.toml."
fi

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

command -v curl >/dev/null 2>&1 || fail "curl is required for HTTPS-only downloads with a GitHub host allowlist."

assert_release_host() {
  case "$1" in https://*) ;; *) fail "Refusing non-HTTPS download URL." ;; esac
  HOST="${1#https://}"
  HOST="${HOST%%/*}"
  case "$HOST" in
    github.com|api.github.com|release-assets.githubusercontent.com|objects.githubusercontent.com) ;;
    *) fail "Refusing release download from untrusted HTTPS host: ${HOST}" ;;
  esac
}

fetch_to() {
  URL="$1"
  DEST="$2"
  HEADERS="${TMP_DIR}/download-headers"
  REDIRECT_COUNT=0
  while [ "$REDIRECT_COUNT" -le 5 ]; do
    assert_release_host "$URL"
    STATUS="$(curl --proto '=https' --tlsv1.2 --max-time 60 --max-redirs 0 -sS -D "$HEADERS" -o "$DEST" -w '%{http_code}' "$URL")" \
      || fail "HTTPS release download failed."
    case "$STATUS" in
      2??) return 0 ;;
      3??)
        [ "$REDIRECT_COUNT" -lt 5 ] || fail "Release download exceeded the HTTPS redirect limit."
        URL="$(awk 'tolower($1) == "location:" { sub(/\r$/, "", $2); location=$2 } END { print location }' "$HEADERS")"
        [ -n "$URL" ] || fail "Release redirect did not include a Location header."
        REDIRECT_COUNT=$((REDIRECT_COUNT + 1))
        ;;
      *) fail "Release download returned HTTP ${STATUS}." ;;
    esac
  done
  fail "Release download exceeded the HTTPS redirect limit."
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

b64_decode_to_file() {
  INPUT="$1"
  OUTPUT="$2"
  if printf '%s' "$INPUT" | base64 --decode > "$OUTPUT" 2>/dev/null; then
    return 0
  fi
  if printf '%s' "$INPUT" | base64 -D > "$OUTPUT" 2>/dev/null; then
    return 0
  fi
  fail "Could not decode base64 Ed25519 verification material."
}

verify_signed_checksums() {
  SUMS_FILE="$1"
  SIG_B64_FILE="$2"
  case "$CORE_SIGNING_PUBLIC_KEY_B64" in
    ""|__RUANGKIT_*)
      fail "Installer signing key is not configured. Maintainers must pin CORE_SIGNING_PUBLIC_KEY_B64 in this script."
      ;;
  esac
  command -v openssl >/dev/null 2>&1 || fail "OpenSSL 3 or newer is required to verify the signed release checksums."
  OPENSSL_VERSION="$(openssl version 2>/dev/null || true)"
  printf '%s\n' "$OPENSSL_VERSION" | grep -Eq '^OpenSSL ([3-9]|[1-9][0-9]+)\.' \
    || fail "OpenSSL 3 or newer is required to verify the signed release checksums."
  PUB_RAW="${TMP_DIR}/signing-public.raw"
  PUB_DER="${TMP_DIR}/signing-public.der"
  PUB_PEM="${TMP_DIR}/signing-public.pem"
  SIG_RAW="${TMP_DIR}/SHA256SUMS.sig.raw"
  b64_decode_to_file "$CORE_SIGNING_PUBLIC_KEY_B64" "$PUB_RAW"
  [ "$(wc -c < "$PUB_RAW" | tr -d ' ')" = "32" ] || fail "Pinned Ed25519 public key must be exactly 32 bytes."
  b64_decode_to_file "$(tr -d '\r\n' < "$SIG_B64_FILE")" "$SIG_RAW"
  [ "$(wc -c < "$SIG_RAW" | tr -d ' ')" = "64" ] || fail "SHA256SUMS signature must be exactly 64 bytes."
  {
    printf '\060\052\060\005\006\003\053\145\160\003\041\000'
    cat "$PUB_RAW"
  } > "$PUB_DER"
  openssl pkey -pubin -inform DER -in "$PUB_DER" -out "$PUB_PEM" >/dev/null 2>&1 \
    || fail "Pinned Ed25519 public key is not valid."
  openssl pkeyutl -verify -pubin -inkey "$PUB_PEM" -rawin -sigfile "$SIG_RAW" -in "$SUMS_FILE" >/dev/null 2>&1 \
    || fail "Release SHA256SUMS Ed25519 signature is invalid."
}

get_expected_sha() {
  SUMS_FILE="$1"
  NAME="$2"
  awk -v name="$NAME" '
    $2 == name && length($1) == 64 && $1 !~ /[^0-9a-fA-F]/ { print tolower($1); count++ }
    END { if (count != 1) exit 2 }
  ' "$SUMS_FILE"
}

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t ruangkit-core)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

log "Installing RuangKitCore native (${OS}/${ARCH}, zero Docker) from versioned GitHub Releases assets"

ASSET_NAME="ruangkit-core-${OS}-${ARCH}"
STAGED_BIN="${TMP_DIR}/ruangkit-core"
BINARY_OK=0
if [ "$BUILD_FROM_SOURCE" -eq 1 ]; then
  command -v cargo >/dev/null 2>&1 || fail "Cargo is required for --build-from-source."
  log "Building from explicit local developer source (${LOCAL_BUILD_DIR})..."
  (
    cd "$LOCAL_BUILD_DIR"
    cargo build --locked --release --bin ruangkit-core
    cp target/release/ruangkit-core "$STAGED_BIN"
  )
  chmod 0755 "$STAGED_BIN"
  BINARY_OK=1
else
  command -v openssl >/dev/null 2>&1 || fail "OpenSSL 3 or newer is required to verify signed release checksums."
  RELEASE_TAG="$RUANGKIT_CORE_VERSION"
  if [ -z "$RELEASE_TAG" ]; then
    RELEASE_INFO="${TMP_DIR}/latest-release.json"
    fetch_to "https://api.github.com/repos/Masih-Awam/RuangKit/releases/latest" "$RELEASE_INFO" \
      || fail "Could not resolve the latest GitHub Release over HTTPS."
    command -v python3 >/dev/null 2>&1 || fail "python3 is required to parse the latest GitHub Release response; pass --version vX.Y.Z to skip release discovery."
    RELEASE_TAG="$(python3 - "$RELEASE_INFO" <<'PY'
import json
import re
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as response:
        payload = json.load(response)
except (OSError, UnicodeError, json.JSONDecodeError):
    raise SystemExit("invalid GitHub Releases JSON")

tag = payload.get("tag_name") if isinstance(payload, dict) else None
if not isinstance(tag, str) or not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:[+-][0-9A-Za-z.-]+)?", tag):
    raise SystemExit("missing or invalid v-prefixed tag_name")
print(tag)
PY
    )" || fail "GitHub Releases response has a missing or invalid v-prefixed tag_name."
  fi
  case "$RELEASE_TAG" in v[0-9]*.[0-9]*.[0-9]*) ;; *) fail "Release version must be a v-prefixed SemVer tag (vX.Y.Z)." ;; esac
  printf '%s\n' "$RELEASE_TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$' \
    || fail "Release version must be a v-prefixed SemVer tag (vX.Y.Z)."
  RELEASE_BASE="https://github.com/Masih-Awam/RuangKit/releases/download/${RELEASE_TAG}"
  SUMS_URL="${RELEASE_BASE}/SHA256SUMS"
  SIGNATURE_URL="${RELEASE_BASE}/SHA256SUMS.sig"
  BINARY_URL="${RELEASE_BASE}/${ASSET_NAME}"
  SUMS_FILE="${TMP_DIR}/SHA256SUMS"
  SIG_FILE="${TMP_DIR}/SHA256SUMS.sig"
  log "Downloading signed release checksums for ${ASSET_NAME}..."
  fetch_to "$SUMS_URL" "$SUMS_FILE" || fail "Could not download SHA256SUMS over HTTPS."
  fetch_to "$SIGNATURE_URL" "$SIG_FILE" || fail "Could not download SHA256SUMS.sig over HTTPS."
  verify_signed_checksums "$SUMS_FILE" "$SIG_FILE"
  EXPECTED_SHA="$(get_expected_sha "$SUMS_FILE" "$ASSET_NAME")" \
    || fail "Signed SHA256SUMS does not contain exactly one valid entry for ${ASSET_NAME}."
  log "Downloading verified release binary ${ASSET_NAME}..."
  fetch_to "$BINARY_URL" "$STAGED_BIN" || fail "Could not download signed release binary over HTTPS."
  GOT_SHA="$(sha256_file "$STAGED_BIN")"
  [ -n "$GOT_SHA" ] || fail "No SHA-256 implementation is available."
  [ "$GOT_SHA" = "$EXPECTED_SHA" ] || fail "SHA-256 mismatch for ${ASSET_NAME}."
  chmod 0755 "$STAGED_BIN"
  BINARY_OK=1
  ok "Verified Ed25519 signature and SHA-256 for ${ASSET_NAME}"
fi

[ "$BINARY_OK" -eq 1 ] || fail "No verified RuangKitCore binary is available."

if [ "$(id -u)" -eq 0 ]; then
  BIN_DIR="/usr/local/bin"
else
  BIN_DIR="${HOME}/.local/bin"
fi
mkdir -p "$BIN_DIR"
TARGET_BIN="${BIN_DIR}/ruangkit-core"

WAS_RUNNING=0
if [ -x "$TARGET_BIN" ]; then
  SERVICE_STATUS="$("$TARGET_BIN" service status 2>/dev/null || true)"
  STATUS_RUNNING=0
  case "$OS" in
    linux)
      if printf '%s\n' "$SERVICE_STATUS" | grep -Eq 'Active:[[:space:]]*active \(running\)'; then STATUS_RUNNING=1; fi
      ;;
    darwin)
      if printf '%s\n' "$SERVICE_STATUS" | grep -Eq '^[[:space:]]*[0-9]+[[:space:]]+-?[0-9]+[[:space:]]+io\.ruangkit\.ruangkit-core$'; then STATUS_RUNNING=1; fi
      ;;
  esac
  if [ "$STATUS_RUNNING" -eq 1 ]; then
    WAS_RUNNING=1
    log "Stopping active RuangKitCore service before binary update (preserving existing SQLite & .env)..."
    "$TARGET_BIN" service stop >/dev/null
  fi
fi

mv -f "$STAGED_BIN" "$TARGET_BIN"
chmod 0755 "$TARGET_BIN"
ok "Installed binary to ${TARGET_BIN} (existing DataDir/SQLite & .env preserved)"

# Ensure BIN_DIR is on PATH for future shells
case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    export PATH="${BIN_DIR}:${PATH}"
    case "$BIN_DIR" in
      "${HOME}/.local/bin")
        EXPORT_LINE='export PATH="$HOME/.local/bin:$PATH"'
        FISH_LINE='fish_add_path "$HOME/.local/bin"'
        ;;
      /usr/local/bin)
        EXPORT_LINE='export PATH="/usr/local/bin:$PATH"'
        FISH_LINE='fish_add_path /usr/local/bin'
        ;;
      *)
        fail "Refusing to write an unrecognized binary directory to shell startup files."
        ;;
    esac
    for PROFILE in "${HOME}/.zshrc" "${HOME}/.bashrc" "${HOME}/.profile"; do
      if [ -f "$PROFILE" ] && ! grep -Fq "$BIN_DIR" "$PROFILE" 2>/dev/null; then
        printf "\n# Added by RuangKitCore installer\n%s\n" "$EXPORT_LINE" >> "$PROFILE"
      fi
    done
    FISH_CFG="${HOME}/.config/fish/config.fish"
    if [ -f "$FISH_CFG" ] && ! grep -Fq "$BIN_DIR" "$FISH_CFG" 2>/dev/null; then
      printf "\n# Added by RuangKitCore installer\n%s\n" "$FISH_LINE" >> "$FISH_CFG"
    fi
    ;;
esac

# Match the Rust CLI native data directory and always pass its absolute .env path.
if [ "$OS" = "darwin" ]; then
  if [ "$(id -u)" -eq 0 ]; then
    DATA_DIR="/Library/Application Support/RuangKitCore"
  else
    DATA_DIR="${HOME}/Library/Application Support/RuangKitCore"
  fi
elif [ "$(id -u)" -eq 0 ]; then
  DATA_DIR="/var/lib/ruangkit-core"
else
  DATA_DIR="${XDG_DATA_HOME:-${HOME}/.local/share}/ruangkit-core"
fi
mkdir -p "$DATA_DIR"
chmod 0700 "$DATA_DIR" || fail "Could not secure ${DATA_DIR} with mode 0700."

# Setup initializes the absolute data directory, .env, database, and secrets.
set -- setup
set -- "$@" --env "${DATA_DIR}/.env"
if [ -n "$RUANGKIT_CLOUD_URL" ]; then
  set -- "$@" --cloud-url "$RUANGKIT_CLOUD_URL"
fi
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
if [ "$WAS_RUNNING" -eq 1 ] && [ "$WITH_SERVICE" -eq 0 ]; then
  "$TARGET_BIN" service start >/dev/null
  ok "Restarted existing RuangKitCore background service"
fi
ok "Random CORE_AUTH_TOKEN auto-generated. View anytime via: ruangkit-core env get --reveal CORE_AUTH_TOKEN"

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
