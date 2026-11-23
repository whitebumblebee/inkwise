#!/usr/bin/env bash
# Kiro Pre Compaction hook.
# Writes a snapshot of the current task, recent decisions and open questions to
# docs/session-notes.md, and prints guidance for the summarizer (the IDE passes stdout to it).
set -uo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
notes="$root/docs/session-notes.md"
cd "$root" || exit 0

# The task in progress is the first "- [-]" line in any spec's tasks.md.
current_task=""
current_tasks_file=""
for f in .kiro/specs/*/tasks.md; do
  [ -f "$f" ] || continue
  line="$(grep -m1 -E '^[[:space:]]*- \[-\]' "$f" || true)"
  if [ -n "$line" ]; then current_task="$line"; current_tasks_file="$f"; break; fi
done
if [ -z "$current_task" ]; then
  for f in .kiro/specs/*/tasks.md; do
    [ -f "$f" ] || continue
    line="$(grep -m1 -E '^[[:space:]]*- \[ \]' "$f" || true)"
    if [ -n "$line" ]; then current_task="(next, not started) $line"; current_tasks_file="$f"; break; fi
  done
fi

# Keep the hand-maintained sections (Decisions, Open questions); replace the snapshot.
keep=""
if [ -f "$notes" ]; then
  keep="$(awk '/^## Snapshot before compaction/{exit} {print}' "$notes")"
fi
[ -z "$keep" ] && keep="# Session notes

Kept by the agent during a session and by the Pre Compaction hook. Read after compaction.

## Decisions
(none yet)

## Open questions
(none yet)
"

{
  printf '%s\n\n' "$keep"
  echo "## Snapshot before compaction ($(date -u +%Y-%m-%dT%H:%MZ))"
  echo
  echo "- Current task: ${current_task:-none found}"
  echo "- Tasks file: ${current_tasks_file:-none}"
  echo "- Files changed since last commit:"
  git status --short 2>/dev/null | head -40 | sed 's/^/  - /'
  echo "- Last KIRO_LOG entry heading: $(grep -E '^## ' docs/KIRO_LOG.md 2>/dev/null | tail -1)"
} > "$notes"

cat <<'EOF'
Keep in the summary: the spec and task id in progress, every decision made with the
product owner (and its reason), open questions waiting for the product owner, the gate
and eval results not yet pasted, and anything marked NOT done. Decisions and open
questions are also in docs/session-notes.md.
EOF
exit 0
