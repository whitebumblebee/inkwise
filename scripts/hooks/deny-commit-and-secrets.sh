#!/usr/bin/env bash
# Kiro PermissionRequest hook (shell tools).
# Denies: git commit, git push, and commands that print or write secrets or .env files.
# Input: hook event JSON on stdin (tool_input.command). Output: a decision JSON on stdout.
# The product owner commits; secrets never pass through the agent.
set -euo pipefail

event="$(cat)"
cmd="$(printf '%s' "$event" | jq -r '.tool_input.command // .permission.command // empty' 2>/dev/null || true)"

deny() {
  jq -cn --arg m "$1" '{hookSpecificOutput:{decision:{behavior:"deny",message:$m}}}'
  exit 0
}

[ -z "$cmd" ] && exit 0   # not a shell call: no decision, normal prompt

# git commit / git push, including `git -C dir commit` and chained forms.
if printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])git([[:space:]]+-[A-Za-z][^[:space:]]*([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+(commit|push)([[:space:]]|$)'; then
  deny "Inkwise rule: never run git commit or git push. The product owner commits. Stage nothing; report the changed files instead."
fi

# Reading, printing or writing .env files (but .env.example is fine).
envfile='\.env(\.[A-Za-z0-9_-]+)?([[:space:]]|$|["'"'"'])'
if printf '%s' "$cmd" | sed -E 's/\.env\.example//g' | grep -Eq "$envfile|\.envrc"; then
  deny "Inkwise rule: commands that read or write .env or .envrc files are blocked. Ask the product owner to set the value, or add the variable name to .env.example."
fi

# Printing the environment or secret values.
if printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])(printenv|env)([[:space:]]*($|[;&|]))|(^|[;&|[:space:]])set[[:space:]]*($|[;&|])|export[[:space:]]+-p|echo[[:space:]].*\$\{?[A-Z_]*(KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|DSN)|gcloud[[:space:]].*secrets[[:space:]]+versions[[:space:]]+access|gcloud[[:space:]].*auth[[:space:]]+(print-access-token|print-identity-token|application-default[[:space:]]+print-access-token)|(cat|less|more|head|tail|bat)[[:space:]].*(\.pem|\.key|credentials\.json|service-account.*\.json)'; then
  deny "Inkwise rule: this command would print or expose a secret. Secrets live in Secret Manager and .env.local; reference them by name only."
fi

exit 0   # no decision: Kiro shows its normal prompt
