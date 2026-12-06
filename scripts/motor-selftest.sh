#!/usr/bin/env bash
# Launches the patched OpenRCT2 build with the neuroMotor self-test plugin.
#
#   scripts/motor-selftest.sh               # watch it; close the game when done
#   scripts/motor-selftest.sh --auto-exit   # quit after the last check; exit 1 on a failure
#
# Uses its own user-data directory (run/motor-selftest), so the normal
# neuro-coaster plugin and settings are not involved.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="${OPENRCT2_BIN:-$ROOT_DIR/vendor/openrct2-build/openrct2}"
OPENRCT2_DATA="${OPENRCT2_DATA_PATH:-$ROOT_DIR/vendor/openrct2-app/usr/share/openrct2}"
RCT2_DATA="${RCT2_DATA_PATH:-$ROOT_DIR/vendor/rct2}"
SCENARIO="${DEFAULT_SCENARIO:-$RCT2_DATA/Scenarios/Crazy Castle.SC6}"
USER_DIR="$ROOT_DIR/run/motor-selftest"
LOG="$USER_DIR/selftest.log"

[ -x "$BIN" ] || { echo "Patched binary not found at $BIN. Run scripts/build-openrct2.sh first." >&2; exit 1; }
[ -f "$SCENARIO" ] || { echo "Scenario not found at $SCENARIO" >&2; exit 1; }

mkdir -p "$USER_DIR/plugin"
cp "$ROOT_DIR/openrct2/selftest/neuro-motor-selftest.js" "$USER_DIR/plugin/"
cat > "$USER_DIR/config.ini" <<EOF
[general]
game_path = "$RCT2_DATA"
play_intro = false
fullscreen_mode = 0
window_width = 1280
window_height = 720
uncap_fps = true
edge_scrolling = false

[network]
advertise = false
EOF

: > "$LOG"
"$BIN" "$SCENARIO" \
  "--user-data-path=$USER_DIR" \
  "--openrct2-data-path=$OPENRCT2_DATA" \
  "--rct2-data-path=$RCT2_DATA" > "$LOG" 2>&1 &
game_pid=$!
trap 'kill "$game_pid" 2>/dev/null || true' EXIT

# Follow the log until the game exits, or until the plugin reports it is done.
tail --pid="$game_pid" -n +1 -f "$LOG" | while IFS= read -r line; do
  case "$line" in
    *"[selftest]"*)
      echo "$line"
      if [ "${1:-}" = "--auto-exit" ] && [[ "$line" == *"[selftest] DONE"* ]]; then
        kill "$game_pid" 2>/dev/null || true
      fi
      ;;
  esac
done

wait "$game_pid" 2>/dev/null || true
trap - EXIT

if ! grep -q '\[selftest\] DONE' "$LOG"; then
  echo "Self-test did not finish. See $LOG" >&2
  exit 1
fi
if grep -q '\[selftest\] FAIL' "$LOG"; then
  exit 1
fi
