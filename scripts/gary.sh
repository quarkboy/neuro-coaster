#!/usr/bin/env bash
set -euo pipefail
# The profile and log can contain private settings.
umask 077

# Configure and launch the dedicated `neuro-coaster` Gary profile on port 8000 (by default)
# using OpenRouter + z-ai/glm-5.3. Never prints or modifies secrets outside the profile DB.

cd "$(dirname "$0")/.."

MODEL="z-ai/glm-5.3"
PORT=8000
RESTART=0
AUTO_ACT=0
PROFILE_NAME="neuro-coaster"
GARY_DIR="${GARY_DIR:-$HOME/projects/neuro-scumm/gary}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --model)
      MODEL="${2:?--model requires a value}"
      shift 2
      ;;
    --port)
      PORT="${2:?--port requires a number}"
      shift 2
      ;;
    --restart)
      RESTART=1
      shift
      ;;
    --auto-act)
      AUTO_ACT=1
      shift
      ;;
    --no-auto-act)
      AUTO_ACT=0
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/gary.sh [--model <id>] [--port <port>] [--restart] [--auto-act | --no-auto-act]

Defaults:
  --model   z-ai/glm-5.3
  --port    8000
  --no-auto-act (wait for SDK prompts)
EOF
      exit 0
      ;;
    *)
      echo "Unknown flag: $1" >&2
      exit 1
      ;;
  esac
done

if ! [[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PORT > 65535 )); then
  echo "Expected a port between 1 and 65535." >&2
  exit 1
fi

profiles_root="$HOME/.local/share/gary-instances"
store_rel="data/dev.govorunb.gary/localstorage/tauri_localhost_0.localstorage"
target_store="$profiles_root/$PROFILE_NAME/$store_rel"
seed_store="${GARY_SEED_STORE:-$HOME/.local/share/dev.govorunb.gary/localstorage/tauri_localhost_0.localstorage}"
if [ ! -f "$target_store" ] && [ ! -f "$seed_store" ]; then
  echo "Set GARY_SEED_STORE to the Gary profile database to copy on first launch." >&2
  exit 1
fi

if [ ! -x "$GARY_DIR/gary-instance.sh" ] || [ ! -x "$GARY_DIR/src-tauri/target/release/gary" ]; then
  echo "Gary binary or gary-instance.sh not found in $GARY_DIR" >&2
  exit 1
fi

if [ "$RESTART" -eq 1 ]; then
  # A PID from an earlier run can now belong to an unrelated process.
  if pids=$(pgrep -x gary || true); then
    for pid in $pids; do
      if grep -Fzxq "XDG_DATA_HOME=$profiles_root/$PROFILE_NAME" "/proc/$pid/environ" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
      fi
    done
  fi
  for _ in $(seq 1 10); do
    code=$(curl -s -m 1 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/mcp" || true)
    [ "$code" = "000" ] && break
    sleep 0.5
  done
fi

mkdir -p "$(dirname "$target_store")" run

python3 -I - "$seed_store" "$target_store" "$MODEL" "$PORT" <<'EOF'
import json
import os
import sqlite3
import sys

seed_path, target_path, model, port = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])

if not os.path.exists(target_path):
    src = sqlite3.connect(f"file:{seed_path}?mode=ro", uri=True)
    dst = sqlite3.connect(target_path)
    src.backup(dst)
    src.close()
    dst.close()

con = sqlite3.connect(target_path)
row = con.execute("SELECT value FROM ItemTable WHERE key='userPrefs'").fetchone()
if not row:
    raise RuntimeError(f"userPrefs missing in {target_path}")

raw_val = row[0]
prefs = json.loads(raw_val.decode("utf-16-le") if isinstance(raw_val, bytes) else str(raw_val))

prefs.setdefault("app", {})["selectedEngine"] = "openRouter"
engines = prefs.setdefault("engines", {})
openrouter = engines.setdefault("openRouter", {})
openrouter["model"] = model
meta = openrouter.setdefault("modelMetadata", {})
meta.setdefault(model, {"contextWindow": 32000})
prefs.setdefault("api", {}).setdefault("server", {})["port"] = port

encoded = json.dumps(prefs).encode("utf-16-le")
con.execute("UPDATE ItemTable SET value=? WHERE key='userPrefs'", (encoded,))
con.commit()
con.close()
EOF

is_up() {
  local code
  code=$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/mcp" || true)
  [ "$code" != "000" ]
}

set_auto_act() {
  python3 -I - "$PORT" "$AUTO_ACT" <<'EOF'
import json
import sys
import urllib.request

port = int(sys.argv[1])
req = urllib.request.Request(
    f"http://127.0.0.1:{port}/mcp",
    data=json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": "set_auto_act", "arguments": {"enabled": sys.argv[2] == "1"}},
    }).encode(),
    headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream"},
)
with urllib.request.urlopen(req, timeout=10) as r:
    result = json.load(r).get("result")
    if not result or result.get("isError"):
        raise SystemExit("Gary did not accept the auto-act setting")
EOF
}

if is_up; then
  set_auto_act
  echo "Gary ($PROFILE_NAME) already listening on http://127.0.0.1:$PORT (model=$MODEL, auto_act=$AUTO_ACT)"
  exit 0
fi

echo "Starting Gary ($PROFILE_NAME) on ws://127.0.0.1:$PORT with openRouter model=$MODEL..."
GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  setsid "$GARY_DIR/gary-instance.sh" "$PROFILE_NAME" --start-server </dev/null > run/gary.log 2>&1 &
echo $! > "run/gary-$PORT.pid"

for _ in $(seq 1 80); do
  if is_up; then
    set_auto_act
    echo "Gary ready on ws://127.0.0.1:$PORT (auto_act=$AUTO_ACT, log: run/gary.log)"
    exit 0
  fi
  sleep 0.5
done

echo "Gary ($PROFILE_NAME) did not come up on port $PORT within 40s (see run/gary.log)" >&2
exit 1
