---
inclusion: always
---

# Inkwise: structure

pnpm monorepo. Package names are `@inkwise/<folder>`. Internal packages are consumed as
TypeScript source (`exports` points at `src/`), so there is no build step between them.

```
apps/
  web/          Next.js App Router: pages, auth, review API (streams), Ask Inkwise,
                Write it for me, reader replay, profile, progress, admin, MCP server (/mcp)
    src/app/        routes only (page.tsx, layout.tsx, route.ts); thin, call into src/server
    src/components/ React components, one folder per component in docs/design/components.md
    src/editor/     TipTap extensions, Yjs/IndexedDB providers, suggestion layer, timing engine
    src/server/     server-only code: auth, repositories via @inkwise/db, API handlers
    src/mcp/        MCP server tools (spec 06)
    src/styles/     globals.css = tokens.css + Tailwind theme
    e2e/            Playwright tests
  sync/         Hocuspocus server: auth by document JWT, load/store encrypted Yjs state,
                enqueue session-end jobs
  jobs/         HTTP handlers called by Cloud Tasks (/tasks/*) and Cloud Scheduler (/cron/*);
                every handler idempotent through job_run
  extension/    Chrome MV3: service worker, content scripts per site, overlay UI
packages/
  core/         pure, framework-free logic shared by every app
    src/rubric/     loader + Zod schema for rubric/rules.yaml and rubric/genres/*.yaml
    src/contracts/  Zod schemas for the Suggestion contract and API payloads
    src/help/       help-level and graduation state machine (pure reducer over events)
    src/crypto/     envelope encryption (AES-256-GCM) with pluggable key wrapping
    src/doc/        ProseMirror schema shared by the editor, sync and seed
  ai/           the AI gateway: providers, model registry, prices, budget, usage events,
                prompt loading and versioning. The only code that talks to a model.
  db/           Drizzle schema (src/schema/*.ts, one file per domain), migrations
                (drizzle/), scoped repository (db.forUser), seed script
rubric/         rules.yaml and genres/*.yaml: the rubric as data
prompts/        <route>/v<N>.md, plus prompts.lock.json (hash per version)
evals/          harness (src/), datasets (<name>/dataset.jsonl), judges, .cache/ (ignored)
docs/           vision, architecture, briefs, design, roadmap, KIRO_LOG, kiro-usage,
                data-model.md (generated), contracts/, evals/<name>/<date>.md results
infra/          Dockerfiles' shared bits, Cloud Run service definitions
scripts/        deploy and setup scripts (all start with scripts/lib/guard-gcloud.sh),
                hooks/ (scripts run by .kiro/hooks)
.kiro/          steering, hooks, skills, agents, specs
```

## Where each kind of code lives
- A rule, lesson or genre allowance → `rubric/` (data), never hard-coded in a prompt or component.
- A prompt → `prompts/<route>/v<N>.md`; loaded only through `@inkwise/ai`.
- A model call → `@inkwise/ai` gateway. Nothing else imports `@google/genai` or another provider SDK.
- A database query → `@inkwise/db` repositories through `db.forUser(userId)`. Apps never
  import `drizzle-orm` query builders against raw tables.
- Encryption → `@inkwise/core/crypto`. Never call `node:crypto` ciphers elsewhere.
- Shared types between client and server → `@inkwise/core/contracts` (Zod, inferred types).
- Pure logic with properties to test (help levels, anchoring maths, profile merge, diffing)
  → `packages/core`, so it can be property-tested without a browser or database.
- Anything that touches `window`, IndexedDB or the DOM → `apps/web/src/editor` or `apps/extension`.

## Naming
- Files: kebab-case. React components: PascalCase exports in kebab-case files.
- Tests sit next to the code: `x.ts` → `x.test.ts`; property tests `x.property.test.ts`.
- Database tables and columns: snake_case. Encrypted columns end in `_enc`.
- Routes and URLs follow the URL map in `docs/architecture.md` and each spec's design.

## Imports
- Apps may import packages; packages never import apps.
- `packages/core` imports nothing from `ai` or `db`. `ai` and `db` may import `core`.
- Server-only modules start with `import "server-only"` in apps/web.
