#!/usr/bin/env bash
# Both MSBuild and CMake must start with the same sources.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PIN_VERSION="$(tr -d '[:space:]' < "$ROOT_DIR/openrct2/PIN.txt")"
SRC_DIR="$ROOT_DIR/vendor/openrct2-src"
PATCH_DIR="$ROOT_DIR/openrct2/patches"

if [ ! -d "$SRC_DIR/.git" ]; then
  echo "Cloning OpenRCT2 ${PIN_VERSION} into $SRC_DIR..."
  git -c core.autocrlf=false clone --depth 1 --branch "$PIN_VERSION" https://github.com/OpenRCT2/OpenRCT2.git "$SRC_DIR"
fi

if [ "$(git -C "$SRC_DIR" rev-parse HEAD)" != "44472e4ff821fa15711624b7fceb87cb9260c8d6" ]; then
  echo "Unexpected OpenRCT2 commit. Review the source pin before building." >&2
  exit 1
fi

actual="$(git -C "$SRC_DIR" describe --tags --exact-match HEAD 2>/dev/null || true)"
if [ "$actual" != "$PIN_VERSION" ]; then
  echo "vendor/openrct2-src is at '${actual:-unknown}', expected ${PIN_VERSION} (openrct2/PIN.txt)." >&2
  exit 1
fi

# Apply each patch unless the tree already contains it. A patch that neither
# applies nor reverse-applies means the tree has other edits; stop rather than guess.
shopt -s nullglob
for patch in "$PATCH_DIR"/*.patch; do
  name="$(basename "$patch")"
  if git -C "$SRC_DIR" apply --reverse --check "$patch" 2>/dev/null; then
    echo "Patch already applied: $name"
  elif git -C "$SRC_DIR" apply --check "$patch" 2>/dev/null; then
    echo "Applying patch: $name"
    git -C "$SRC_DIR" apply "$patch"
  else
    echo "Patch $name does not apply to vendor/openrct2-src." >&2
    echo "Reset the tree (git -C vendor/openrct2-src status) or refresh the patch." >&2
    exit 1
  fi
done
