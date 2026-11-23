#!/usr/bin/env bash
# Kiro Post Compaction hook. Its stdout is added to the conversation, so the agent
# re-reads the session notes and the current tasks.md before continuing.
set -uo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root" || exit 0

echo "Context was compacted. Before continuing, re-read the session notes and the current tasks file below."
echo
echo "===== docs/session-notes.md ====="
cat docs/session-notes.md 2>/dev/null || echo "(missing)"

tasks_file="$(grep -m1 -E '^- Tasks file: ' docs/session-notes.md 2>/dev/null | sed 's/^- Tasks file: //')"
if [ -z "$tasks_file" ] || [ ! -f "$tasks_file" ]; then
  tasks_file="$(ls -t .kiro/specs/*/tasks.md 2>/dev/null | head -1)"
fi
if [ -n "$tasks_file" ] && [ -f "$tasks_file" ]; then
  echo
  echo "===== $tasks_file ====="
  cat "$tasks_file"
fi
exit 0
