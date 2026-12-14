#!/usr/bin/env bash
# Builds the pinned OpenRCT2 source with the neuro-coaster patches applied.
#
#   scripts/build-openrct2.sh            # fetch (if needed), patch, configure, build
#   scripts/build-openrct2.sh --clean    # same, from an empty build directory
#
# Output: vendor/openrct2-build/openrct2 (GUI) and openrct2-cli (headless).
# Game data still comes from the release AppImage (scripts/setup-openrct2.sh);
# only the binaries are rebuilt.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$ROOT_DIR/vendor/openrct2-src"
BUILD_DIR="$ROOT_DIR/vendor/openrct2-build"

JSON_VERSION="3.11.3"
JSON_DIR="$ROOT_DIR/vendor/deps/nlohmann-json-$JSON_VERSION"

for tool in git cmake ninja curl sha256sum; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done

bash "$ROOT_DIR/scripts/prepare-openrct2.sh"

# OpenRCT2 includes <nlohmann/json.hpp> without a CMake check, and builds with
# -fno-char8_t, which nlohmann/json 3.12 (the version distros now ship) does not
# compile under. Always use a pinned 3.11.3 header-only copy in vendor/deps.
mkdir -p "$JSON_DIR/nlohmann"
while read -r sum file; do
  target="$JSON_DIR/nlohmann/$file"
  if ! echo "$sum  $target" | sha256sum --check --status 2>/dev/null; then
    echo "Fetching nlohmann/json $JSON_VERSION: $file"
    curl -fsSL -o "$target" \
      "https://raw.githubusercontent.com/nlohmann/json/v$JSON_VERSION/single_include/nlohmann/$file"
    echo "$sum  $target" | sha256sum --check --status || {
      echo "Checksum mismatch for $target" >&2
      exit 1
    }
  fi
done <<'SUMS'
9bea4c8066ef4a1c206b2be5a36302f8926f7fdc6087af5d20b417d0cf103ea6 json.hpp
5cefbba751baf5243033fd894c70be9b37103d64b3d3a959e4173197d71137b9 json_fwd.hpp
SUMS

if [ "${1:-}" = "--clean" ]; then
  rm -rf "$BUILD_DIR"
fi

cmake -S "$SRC_DIR" -B "$BUILD_DIR" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_FLAGS="-isystem $JSON_DIR" \
  -DOPENRCT2_USE_CCACHE=OFF \
  -DDISABLE_DISCORD_RPC=ON \
  -DDISABLE_VERSION_CHECKER=ON \
  -DDOWNLOAD_TITLE_SEQUENCES=OFF \
  -DDOWNLOAD_OBJECTS=OFF \
  -DDOWNLOAD_OPENSFX=OFF \
  -DDOWNLOAD_OPENMUSIC=OFF

cmake --build "$BUILD_DIR" --target openrct2 openrct2-cli

"$BUILD_DIR/openrct2-cli" --version | head -n 2
echo "Built $BUILD_DIR/openrct2 and $BUILD_DIR/openrct2-cli"
