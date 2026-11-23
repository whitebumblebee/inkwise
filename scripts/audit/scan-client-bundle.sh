#!/usr/bin/env bash
# Fails if anything shipped to a browser or the extension looks like a key or secret.
# Scans apps/web/.next/static (client JS/CSS) and apps/extension/dist. Run after `pnpm build`.
# Prints file names and the pattern name only, never the matching text.
set -uo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
targets=()
[ -d "$root/apps/web/.next/static" ] && targets+=("$root/apps/web/.next/static")
[ -d "$root/apps/extension/dist" ] && targets+=("$root/apps/extension/dist")
if [ ${#targets[@]} -eq 0 ]; then echo "nothing built to scan (run pnpm build)" >&2; exit 1; fi

declare -a names=("Google API key" "OpenAI-style key" "Anthropic key" "Postgres URL" "Private key" "Secret variable name")
declare -a pats=('AIza[0-9A-Za-z_-]{35}' 'sk-[A-Za-z0-9_-]{32,}' 'sk-ant-[A-Za-z0-9_-]{20,}' 'postgres(ql)?://[^"'"'"' ]+:[^"'"'"' ]+@' '-----BEGIN [A-Z ]*PRIVATE KEY-----' '(GEMINI_API_KEY|AUTH_SECRET|SYNC_JWT_SECRET|DATABASE_URL|AUTH_GOOGLE_SECRET|AUTH_RESEND_KEY|LOCAL_KEK_BASE64)')
found=0
for i in "${!pats[@]}"; do
  files="$(grep -rlE -- "${pats[$i]}" "${targets[@]}" 2>/dev/null || true)"
  if [ -n "$files" ]; then
    found=1
    echo "FOUND ${names[$i]} in:"; printf '%s\n' "$files" | sed "s|$root/|  |"
  fi
done
if [ $found -eq 1 ]; then exit 1; fi
echo "client bundle scan: clean (${targets[*]#$root/})"
