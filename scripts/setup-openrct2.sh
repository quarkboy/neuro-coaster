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
  if [ ! -f "$APPIMAGE" ]; then
    echo "Downloading OpenRCT2 ${PIN_VERSION}..."
    curl -fL --progress-bar -o "$APPIMAGE" "$URL"
  fi
  chmod +x "$APPIMAGE"
  echo "Extracting AppImage into $APP_DIR..."
  rm -rf "$VENDOR_DIR/squashfs-root" "$APP_DIR"
  (cd "$VENDOR_DIR" && "$APPIMAGE" --appimage-extract >/dev/null && mv squashfs-root openrct2-app)
fi

"$APP_DIR/usr/bin/openrct2-cli" --version | head -n 4

if [ ! -d "$VENDOR_DIR/rct2/Data" ]; then
  echo "WARNING: $VENDOR_DIR/rct2/Data not found. Set RCT2_DATA_PATH in .env or copy RCT2 Data/ObjData/Scenarios/Tracks into vendor/rct2/."
else
  echo "RCT2 assets present at $VENDOR_DIR/rct2"
fi
