#!/usr/bin/env bash
# Kiro File Save hooks call this with a pnpm script name, e.g. `run-on-save.sh test:rubric`.
# Prints a short result; on failure exits 1 so Kiro sends stderr to the agent.
set -uo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root" || exit 0
cat > /dev/null   # drain the event JSON

script="$1"
out="$(pnpm -s "$script" 2>&1)"
status=$?
if [ $status -eq 0 ]; then
  echo "pnpm $script passed."
  printf '%s\n' "$out" | tail -5
  exit 0
fi
{
  echo "pnpm $script FAILED (exit $status). Fix this before continuing:"
  printf '%s\n' "$out" | tail -60
} >&2
exit 1
