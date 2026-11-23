---
name: privacy-audit
description: Run the read-only privacy-auditor agent to check that document text never reaches logs, errors or analytics, that every query is scoped to the signed-in user, and that no API key reaches the browser or the extension. Use at every CHECKPOINT that touches data, AI, sync, jobs, MCP or the extension, and at spec close.
---

# /privacy-audit

1. Decide the scope: the current diff by default, or the paths given after the command
   (`/privacy-audit apps/sync`). At spec close, audit the whole repo.
2. Run the mechanical checks first and keep their output for the agent:
   - `pnpm -s test --run packages/db/src/isolation.test.ts` (the isolation test)
   - `pnpm -s build --filter @inkwise/web` then
     `bash scripts/audit/scan-client-bundle.sh` (searches `.next/static` and
     `apps/extension/dist` for key prefixes and secret variable names)
3. Invoke the **privacy-auditor** sub-agent with the scope, the check output, and the list
   of files that log, report errors, build prompts, query the database, or ship to a browser.
4. Report its findings ranked by severity, each with file:line and evidence. A finding
   that breaks a never-broken rule is a Blocker; the task can't be marked done until it's fixed.
5. Add a line to the KIRO_LOG entry: "privacy-audit: N findings (N blockers)".
