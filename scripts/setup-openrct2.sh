#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PIN_VERSION="$(tr -d '[:space:]' < "$ROOT_DIR/openrct2/PIN.txt")"
VENDOR_DIR="$ROOT_DIR/vendor"
APP_DIR="$VENDOR_DIR/openrct2-app"
APPIMAGE="$VENDOR_DIR/OpenRCT2-${PIN_VERSION}-linux-x86_64.AppImage"
URL="https://github.com/OpenRCT2/OpenRCT2/releases/download/${PIN_VERSION}/OpenRCT2-${PIN_VERSION}-linux-x86_64.AppImage"

mkdir -p "$VENDOR_DIR"

if [ ! -x "$APP_DIR/usr/bin/openrct2-cli" ]; then
  # Verify the GitHub release asset before running its extraction code.
  expected="d02ecb52d946d1e5f00db53a164fadbd41bbb8636f6f5cdddb44d954a3bcdb64"
  staging="$(mktemp -d "$VENDOR_DIR/openrct2-setup.XXXXXXXX")"
  trap 'rm -rf -- "$staging"' EXIT
  candidate="$APPIMAGE"
  if [ ! -f "$candidate" ]; then
    echo "Downloading OpenRCT2 ${PIN_VERSION}..."
    candidate="$staging/download"
    curl -fL --progress-bar -o "$candidate" "$URL"
  fi
  if ! echo "$expected  $candidate" | sha256sum --check --status; then
    echo "Checksum mismatch for $APPIMAGE. Check the release and cached download." >&2
    exit 1
  fi
  if [ "$candidate" != "$APPIMAGE" ]; then
    mv "$candidate" "$APPIMAGE"
  fi
  chmod +x "$APPIMAGE"
  echo "Extracting AppImage into $APP_DIR..."
  (cd "$staging" && "$APPIMAGE" --appimage-extract >/dev/null)
  test -x "$staging/squashfs-root/usr/bin/openrct2-cli"
  if [ -e "$APP_DIR" ]; then
    echo "Incomplete installation at $APP_DIR. Move it aside before retrying." >&2
    exit 1
  fi
  mv "$staging/squashfs-root" "$APP_DIR"
fi

"$APP_DIR/usr/bin/openrct2-cli" --version | head -n 4

if [ ! -d "$VENDOR_DIR/rct2/Data" ]; then
  echo "WARNING: $VENDOR_DIR/rct2/Data not found. Set RCT2_DATA_PATH in .env or copy RCT2 Data/ObjData/Scenarios/Tracks into vendor/rct2/."
else
  echo "RCT2 assets present at $VENDOR_DIR/rct2"
fi
