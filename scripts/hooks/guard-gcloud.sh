#!/usr/bin/env bash
# Kiro PreToolUse hook (shell tools).
# Blocks any shell command that calls gcloud (or a deploy script) unless it uses the
# Inkwise gcloud config and the configured account and project are the Inkwise ones
# from .env.example. Exit 2 blocks the tool call; stderr is the reason.
set -uo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
event="$(cat)"
cmd="$(printf '%s' "$event" | jq -r '.tool_input.command // empty' 2>/dev/null || true)"
[ -z "$cmd" ] && exit 0

# Only commands that reach Google Cloud.
if ! printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]/])(gcloud|gsutil|bq)([[:space:]]|$)|scripts/deploy-|scripts/gcp-'; then
  exit 0
fi

expected_config="$HOME/.config/gcloud-inkwise"
_read_var() {
  local key="$1" val=""
  if [ -f "$root/.envrc" ]; then
    val="$(grep -E "^(export[[:space:]]+)?$key=" "$root/.envrc" | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]*#.*$//; s/^["'"'"']//; s/["'"'"']$//' || true)"
  fi
  if [ -z "$val" ] && [ -f "$root/.env.example" ]; then
    val="$(grep -E "^$key=" "$root/.env.example" | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]*#.*$//; s/^["'"'"']//; s/["'"'"']$//' || true)"
  fi
  printf '%s' "$val"
}
want_project="${INKWISE_GCP_PROJECT:-$(_read_var INKWISE_GCP_PROJECT)}"
want_account="${INKWISE_GCP_ACCOUNT:-$(_read_var INKWISE_GCP_ACCOUNT)}"

# Repo scripts source scripts/lib/guard-gcloud.sh, which sets and checks the config itself.
uses_repo_script=0
if printf '%s' "$cmd" | grep -Eq '^[[:space:]]*(bash[[:space:]]+)?(\./)?scripts/(deploy-|gcp-)[a-z0-9-]+\.sh'; then
  uses_repo_script=1
fi

# Otherwise the command must set CLOUDSDK_CONFIG to the Inkwise config inline,
# or the hook's own environment must already have it.
inline_ok=0
inkwise_cfg_re='CLOUDSDK_CONFIG=("|'"'"')?(\$HOME|\$\{HOME\}|~|'"$HOME"')/\.config/gcloud-inkwise("|'"'"'|[[:space:]]|$)'
if printf '%s' "$cmd" | grep -Eq "$inkwise_cfg_re"; then
  inline_ok=1
fi
# Any other inline CLOUDSDK_CONFIG (another account's config) is always blocked.
if printf '%s' "$cmd" | grep -Eo 'CLOUDSDK_CONFIG=[^[:space:];&|]+' | grep -Evq "$inkwise_cfg_re"; then
  echo "Blocked: CLOUDSDK_CONFIG points at a non-Inkwise gcloud config. Use \"\$HOME/.config/gcloud-inkwise\" only." >&2
  exit 2
fi
if [ "$uses_repo_script" -eq 0 ] && [ "$inline_ok" -eq 0 ] && [ "${CLOUDSDK_CONFIG:-}" != "$expected_config" ]; then
  echo "Blocked: gcloud must run with CLOUDSDK_CONFIG=\"\$HOME/.config/gcloud-inkwise\" (prefix the command with it, or use a scripts/deploy-*.sh script)." >&2
  exit 2
fi

# An explicit --project must be the Inkwise project.
other="$(printf '%s' "$cmd" | grep -Eo -- '--project[= ][A-Za-z0-9_-]+' | sed -E 's/--project[= ]//' | grep -vx "$want_project" | head -1 || true)"
if [ -n "$other" ]; then
  echo "Blocked: --project $other is not the Inkwise project ($want_project)." >&2
  exit 2
fi

# The Inkwise config itself must point at the Inkwise account and project.
have_project="$(CLOUDSDK_CONFIG="$expected_config" gcloud config get project 2>/dev/null)"
have_account="$(CLOUDSDK_CONFIG="$expected_config" gcloud config get account 2>/dev/null)"
if [ "$have_project" != "$want_project" ] || [ "$have_account" != "$want_account" ]; then
  echo "Blocked: the Inkwise gcloud config points at account '$have_account' / project '$have_project'; expected '$want_account' / '$want_project' (from .env.example)." >&2
  exit 2
fi

exit 0
