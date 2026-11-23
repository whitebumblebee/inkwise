#!/usr/bin/env bash
# Sourced by every script that calls gcloud. Pins the Inkwise gcloud config and stops
# unless its account and project match .env.example. Never touches another account.
set -euo pipefail

INKWISE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"

_env_example() { grep -E "^$1=" "$INKWISE_ROOT/.env.example" | cut -d= -f2- | sed 's/[[:space:]]*#.*$//'; }
INKWISE_GCP_ACCOUNT="$(_env_example INKWISE_GCP_ACCOUNT)"
INKWISE_GCP_PROJECT="$(_env_example INKWISE_GCP_PROJECT)"
INKWISE_GCP_REGION="$(_env_example INKWISE_GCP_REGION)"
export INKWISE_GCP_ACCOUNT INKWISE_GCP_PROJECT INKWISE_GCP_REGION

if [ ! -d "$CLOUDSDK_CONFIG" ]; then
  echo "Stop: $CLOUDSDK_CONFIG doesn't exist. Run: CLOUDSDK_CONFIG=\"\$HOME/.config/gcloud-inkwise\" gcloud auth login" >&2
  exit 1
fi
_have_account="$(gcloud config get account 2>/dev/null || true)"
_have_project="$(gcloud config get project 2>/dev/null || true)"
if [ "$_have_account" != "$INKWISE_GCP_ACCOUNT" ] || [ "$_have_project" != "$INKWISE_GCP_PROJECT" ]; then
  echo "Stop: gcloud is '$_have_account' / '$_have_project'; expected '$INKWISE_GCP_ACCOUNT' / '$INKWISE_GCP_PROJECT' (.env.example)." >&2
  exit 1
fi

# Every gcloud call below this point is explicit about project and region.
gc() { gcloud --project "$INKWISE_GCP_PROJECT" --quiet "$@"; }
