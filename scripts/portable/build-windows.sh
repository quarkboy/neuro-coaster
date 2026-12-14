#!/usr/bin/env bash
# Run in Git Bash with Visual Studio installed, as in upstream's x64 build.
set -eo pipefail
cd "$(dirname "$0")/../.."
bash scripts/prepare-openrct2.sh
pin=$(tr -d '[:space:]' < openrct2/PIN.txt)
asset="OpenRCT2-$pin-windows-portable-x64.zip"
if [[ ! -e vendor/$asset ]]; then
  curl -fsSL --retry 3 "https://github.com/OpenRCT2/OpenRCT2/releases/download/$pin/$asset" -o "vendor/$asset"
fi
(
  cd vendor/openrct2-src
  export PLATFORM=x64 CONFIGURATION=Release DISTANCE_FROM_TAG=0
  export OPENRCT2_VERSION="${pin#v}" OPENRCT2_BUILD_SERVER=neuro-coaster
  export GITHUB_ACTIONS=true GITHUB_REF="refs/tags/$pin" GITHUB_SHA="$(git rev-parse HEAD)"
  . scripts/setenv -q
  build
)
mkdir -p vendor/openrct2-build
cp vendor/openrct2-src/bin/openrct2.{exe,com} vendor/openrct2-build/
