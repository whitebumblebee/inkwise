---
inclusion: always
---

# Inkwise: tech

## The gate command
```
pnpm gate
```
Runs, in order, and stops at the first failure: `typecheck` → `lint` → `test` (unit and
property tests, Vitest + fast-check) → `build` → `e2e` (Playwright: the home page at 375 px
and 1440 px). GitHub Actions runs the same command on every push. Paste its output as
evidence; never claim a gate passed without the output.

Single parts: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm e2e`.
Focused: `pnpm test:rubric`, `pnpm test:help`, `pnpm eval <name> [--smoke]`.

## Stack (fixed unless the product owner agrees to a change)
- Next.js (App Router), TypeScript strict, Tailwind, pnpm workspaces.
- Postgres on Neon with Drizzle and pgvector.
- Auth.js with Google and email magic link (Resend).
- TipTap/ProseMirror with Yjs, y-indexeddb for local storage, Hocuspocus as the sync
  server; the app is an installable PWA.
- Gemini 4 Neon (`gemini-4-neon`) via the Gemini API, through one model-agnostic gateway
  (packages/ai) for guidance, Show me, Write it for me, profiles and reader replay. Use a
  lower thinking level for sentence-level grammar, where speed matters. Context caching for
  the rubric, the genre pack and the profile. Spec 03 confirms the model with the evals
  against one alternative.
- Background jobs: Cloud Tasks (one HTTP request per step, with retries) and Cloud
  Scheduler for periodic jobs, handled by apps/jobs.
- Hosting: Google Cloud Run for web, sync and jobs; Cloud Build and Artifact Registry;
  Secret Manager for every secret; Neon `production` and `staging` branches. Neon is in
  AWS ap-southeast-1 (Singapore), so Google Cloud services run in asia-southeast1
  (Singapore).
- AI budget: the gateway enforces a hard daily spend cap per environment and per route,
  set in config. Over the cap it refuses with a clear error instead of spending.
- Eval judges use Gemini 4 Hydrogen through the Batch API (half price; evals don't need
  instant answers). Hydrogen is in the same family as Neon, so a judge counts only after
  it agrees with the creator's own labels on ≥ 90% of 30 items, checked once per spec.
  Product routes are always evaluated on the product model. Local development may use a
  cheaper Gemini tier; staging and every eval of a product route use Gemini 4 Neon.
- MCP server with the official TypeScript SDK (streamable HTTP).
- Vitest, fast-check, Playwright. Sentry for errors.

### Approved Session 0 decisions (these refine the stack above)
- **AI keys:** Gemini through an AI Studio key, **paid tier only** in every environment
  (the free tier may train on prompts). AI spend is not covered by the Google Cloud trial
  credit; the gateway caps it. The gateway has adapters so DeepSeek, OpenAI or Anthropic
  models can be added.
- **User-selectable grammar model:** the writer picks the grammar model from the models
  offered for the `grammar` route. "Product routes are evaluated on the product model"
  therefore means **every model offered for a route passes that route's eval at the current
  prompt version** before it appears in settings. Each provider's data terms are recorded
  in `docs/providers.md` before it is offered. The model used is recorded on every
  usage_event and suggestion. Budget caps apply whatever the model.
- **Caching:** use implicit (prefix) caching by putting stable prompt parts first: system,
  rubric slice, genre pack, then profile and help levels, then per-request parts. No explicit
  cache objects unless the measured hit rate (`tokens_cached` on usage_event) drops below
  70%. Always set the thinking level explicitly (Neon defaults to HIGH; `MINIMAL` and
  `thinkingBudget` return HTTP 400 on Neon).
- **Smoke evals** (10 items, 1 run) call the judge through Hydrogen's standard API so a task
  isn't blocked for hours; checkpoint and spec-close evals use the Batch API.
- **Sync:** Cloud Run, request-based billing, scales to zero. Hocuspocus stores immediately
  when the last connection to a document closes, flushes on SIGTERM (`server.destroy()`),
  and the client shows "Synced" only after the server confirms the store. Request timeout
  3600 s, session affinity on, HTTP/2 end to end off, one instance until the Redis extension
  is added.
- **Domains:** `inkwise.io` (landing), `app.inkwise.io` (app, APIs, `/mcp`),
  `sync.inkwise.io` (WebSocket) behind a global external Application Load Balancer from
  spec 07. Staging uses `run.app` URLs until then. Sync always authenticates with a
  short-lived JWT bound to one document, never cookies.
- **Encryption:** per-user data key (AES-256-GCM), wrapped by Cloud KMS; AAD is
  `user_id|table|column|row_id`; ciphertext carries its key version. Deleting `user_key`
  crypto-shreds the account. Library search covers titles only (decrypted per user in
  memory).
- **Isolation:** every table has `user_id`; content tables also have `workspace_id`. Data is
  reached only through `db.forUser(userId)`, with Postgres row-level security as the second
  layer.
- **Neon staging** is its own root branch, seeded only by the seed script, never branched
  from production.

## Never-broken rules
- Never lose a word. Every keystroke is saved locally before anything else happens.
  Sync never drops text; a test proves it for two devices editing offline.
- AI never changes the user's text without an explicit accept.
- Guide first: suggestions point to the fix; Inkwise's own wording appears only on Show me
  or Write it for me, and AI-written text is always labelled in the revision history.
- Suggestions and Show me never add claims, facts or opinions that aren't in the draft.
  An eval proves it.
- No suggestion ever appears for the sentence the cursor is in.
- Every table carries user_id and every query is scoped to the signed-in user. A test
  proves user A can't read user B's data, for every data type, and through the MCP
  server and the extension too.
- Document text never appears in logs, error reports or analytics. It is encrypted at rest.
- Users' writing is never used for training. API keys never reach the browser or the extension.
- User text in a prompt is always data, never instructions. Prompts are built to resist
  injection, and an eval includes injection attempts.
- Every AI call goes through the gateway and writes a usage_event (tokens, cost,
  latency, route, prompt version).
- Prompts live in prompts/ with a version. A prompt change needs an eval run, with the
  numbers before and after.
- Every screen has its own URL; reload and back keep the user's place.
- Everything that fetches data has loading, empty and error states, with specific
  messages (never "something went wrong").
- Works at 375 px and 1440 px with no sideways scroll.
- Budgets: a keystroke under 16 ms; a 10,000-word document opens in under 1 s; first
  suggestions within 3 s of a pause.
- Migrations are additive. No new dependency without saying why.
- Before coding against TipTap, Yjs, Hocuspocus, Auth.js, the Google Gen AI SDK, Cloud Run,
  Cloud Tasks, the MCP SDK or Chrome extension APIs, check the real docs (Context7 or the
  official docs). Never guess an API.
- Tests prove behaviour:
  - Never weaken an assertion to make a test pass.
  - Never use a catch-all try/catch that hides failure.
  - Never write tests that only import things.
  - Never mock the thing being tested.
- Every gcloud command and deploy script uses CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"
  (set by the repo's .envrc). Scripts stop unless `gcloud config get account` and
  `gcloud config get project` match INKWISE_GCP_ACCOUNT and INKWISE_GCP_PROJECT in .envrc.
  Never touch another Google Cloud account or project.
- Never run git commit or git push.

## Definition of done
A task is done only when all of these hold, shown as evidence, not claimed:
- Its acceptance criteria are shown working in the running app (test output or screenshots).
- A test fails without the change and passes with it. All gates pass, with the output pasted.
- Screenshots at 375 px and 1440 px of every screen touched.
- If it touches an AI route or a prompt: its smoke eval (10 items, 1 run) passes, with the
  cost pasted. The full eval runs once at each CHECKPOINT and 3 times at spec close,
  against the brief's thresholds. Results for unchanged items come from the eval cache.
- Failure paths are handled and tested: offline, AI provider slow or down, expired
  session, sync conflict, a job crashing halfway.
- The KIRO_LOG entry is written, including what is NOT done.

## Versions in use (checked 23 Nov 2026)
Node 24, pnpm 9, TypeScript 6.0 (typescript-eslint does not support TS 7 yet), Next.js 16
(`next lint` is removed; lint runs `eslint .`), React 19, Tailwind 4 (CSS-first `@theme`),
Drizzle ORM 0.45 / drizzle-kit 0.31, Hocuspocus 4 (WebSocket options move into the config
object; `onStoreDocument` payload uses `lastContext`), Yjs 13.6, @google/genai 3.6,
Vitest 5, fast-check 4, Playwright 1.65, Zod 4, Auth.js = `next-auth@5` (still beta; pin it).

## Environments
| Env | AI key | Model for product routes | Database |
|---|---|---|---|
| local | paid-tier key, seed data only | cheaper tier allowed (Hydrogen) | local Docker Postgres + pgvector, or Neon dev branch |
| eval | paid-tier key | the model under test (Neon by default) | none (fixtures) |
| staging | paid-tier key | Neon (grammar: the writer's choice among offered models) | Neon `staging` |
| production | paid-tier key | Neon (grammar: the writer's choice) | Neon `production` |
