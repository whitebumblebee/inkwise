#!/usr/bin/env bash
# Fails if anything shipped to a browser or the extension looks like a key or secret.
# Scans apps/web/.next/static (client JS/CSS) and apps/extension/dist, or the dirs given.
# `pnpm build` runs it last; CI and the privacy-audit skill call it too.
# The checks live in scan-client-bundle.mjs. It prints file names and the check name only,
# never the matching text.
set -euo pipefail
exec node "$(cd "$(dirname "$0")" && pwd)/scan-client-bundle.mjs" "$@"
