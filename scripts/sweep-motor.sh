#!/usr/bin/env bash
# Usage: bash scripts/sweep-motor.sh /path/to/park-with-litter-and-unbalanced-patrols.park
set -euo pipefail
save=${1:?Supply a park with reachable litter and large, unbalanced automatic patrols}
test -f "$save" || { echo "Cannot read $save" >&2; exit 1; }
save=$(realpath "$save")
cd "$(dirname "$0")/.."
mkdir -p run
export MOTOR_TRACE
MOTOR_TRACE=$(mktemp run/widget-trace-XXXXXX)
failed=()
for name in land service build draft patrol cleanup maintenance tunnel path scenery grounds guest finance courses; do
  args=()
  case "$name" in cleanup|maintenance) args=("$save");; esac
  echo "Running $name"
  if ! node --import ./scripts/trace-motor.ts "scripts/test-$name-motor.ts" "${args[@]}"; then
    failed+=("$name")
  fi
done
if ((${#failed[@]})); then
  echo "Failed exercises: ${failed[*]}. Incomplete trace at $MOTOR_TRACE" >&2
  exit 1
fi
mv "$MOTOR_TRACE" run/widget-trace.jsonl
