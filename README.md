# Inkwise

![Inkwise — Own your ink. Skip the slop.](./docs/assets/inkwise-poster.jpg)

**Own your ink. Skip the slop.**

Inkwise is an offline-first AI writing editor that helps you write clear, correct English anyone can understand — while teaching you the rules of the language and keeping your voice unmistakably yours.

> **Kiroween 2026 — Frankenstein Category**
> Inkwise stitches together five parts that rarely cooperate: a stateless LLM, a long-term versioned model of one person's voice, a deterministic offline-first CRDT sync engine (keeping AI suggestions anchored across devices), a Chrome MV3 extension inside third-party editors (Gmail, LinkedIn, X), and an MCP server so other AI tools can write in your voice.

---

## Why Inkwise exists

English is the world's shared language, yet writers today get pushed into a false choice: publish rough drafts that don't land clearly, or hand their words to AI and come out sounding like the same generic slop as everyone else.

Inkwise is built for people who write for their work — content creators (scripts, blogs, social posts), authors (novels, short stories), and knowledge workers (design docs, reports, emails), especially writers using English as a second language. Instead of ghostwriting over you, Inkwise teaches you how clear English works, sharpens how you express your own ideas, and grows with you from active coach into a quiet lifelong editor.

## How it works

- **One rubric, six lenses (`rubric/rules.yaml`):** Every check evaluates whether a passage has a real idea, is specific, says it once, is written for the reader, is easy to read, and uses correct English (including common ESL patterns). Every rule carries a short lesson quoting your own sentence.
- **Genre packs (`rubric/genres/`):** Rules, allowances, and limits adapt across six genres — video/shorts scripts, blogs, social posts, fiction, technical/scientific writing, and email.
- **Guide first, write only when asked:**
  - Suggestions explain what is wrong and how to fix it yourself.
  - **Show me** reveals a rewrite in your voice only when you ask.
  - **Ask Inkwise** opens a draft-aware chat.
  - **Write it for me** nudges you to try first, labels any AI-written text in revision history, and never counts it toward skill progress.
- **Timing that stays out of your way:** Grammar waits until a sentence ends (~1.5 s pause); style waits until you leave a paragraph (or pause 4 s); ideas, structure, and **Reader replay** run only on request. No suggestion ever appears on the sentence holding your cursor. Three modes: `Focus`, `Gentle` (default), and `Coach`.
- **Writer profile with no onboarding wall:** No writing samples required upfront (optional if you want). Inkwise learns **how you think** and **how you write** from your drafts and reactions, tagging each trait with evidence quotes as a **strength**, **your voice**, or a **habit to change**.
- **From coach to quiet editor:** Per rule and per genre, coaching steps down from **Pointer → Hint → Question → Mastered**. Master the core rules in a genre and you **graduate** to proofreading and on-demand review mode — Inkwise stays beside you as a quiet editor, and brings coaching back only if an old habit returns.
- **Write anywhere:** Installable offline-first PWA synced across devices, a Chrome MV3 extension for Gmail/LinkedIn/X, and a Streamable HTTP MCP server (`review_draft`, `get_voice_profile`, `get_rules`).

---

## Architecture

```text
Browser (installable PWA)                      Google Cloud Run (asia-southeast1)
┌──────────────────────────────┐        ┌──────────────────────────────────────┐
│ Next.js 16 UI                │ HTTPS  │ apps/web                             │
│ TipTap editor + Yjs CRDT     │───────▶│  pages, Auth.js, streaming review    │
│ IndexedDB (offline-first)    │        │  API, Ask Inkwise, Write it for me,  │
│ Suggestion anchor layer      │        │  reader replay, profile, /progress,  │
│ Timing engine                │        │  admin, MCP server (/mcp)            │
└──────────────┬───────────────┘        └──────────────────┬───────────────────┘
               │ WebSocket (Yjs updates,                   │ @inkwise/ai gateway
               │ document-scoped JWT)                      ▼
               ▼                        ┌──────────────────────────────────────┐
┌──────────────────────────────┐        │ Gemini 4 Neon (default product model)│
│ apps/sync (Hocuspocus 4)     │        │ Gemini 4 Hydrogen (eval judge)       │
│ merges & relays device edits │        │ user-selectable grammar models       │
│ flushes encrypted Yjs state  │        │ usage_event metering + daily cap     │
└──────────────┬───────────────┘        └──────────────────────────────────────┘
               │ saves state, enqueues session-end jobs
               ▼
┌──────────────────────────────┐        ┌──────────────────────────────────────┐
│ Neon Postgres + pgvector     │◀──────▶│ apps/jobs (Cloud Tasks & Scheduler)  │
│ (ap-southeast-1)             │        │ idempotent profile updates, help     │
│ RLS + per-user AES-256-GCM   │        │ state transitions, snapshots,        │
│ envelope encryption (KMS)    │        │ weekly summaries                     │
└──────────────────────────────┘        └──────────────────────────────────────┘
Chrome extension (Gmail, LinkedIn, X) & external AI tools (MCP) → apps/web APIs
Email: Resend  ·  Errors: Sentry (document text stripped)
```

- **Why a dedicated sync service:** Every keystroke writes to IndexedDB locally before hitting the network. `apps/sync` merges offline edits deterministically via Yjs and keeps suggestion underlines anchored with Yjs relative positions even when text changes on another device.
- **Model-agnostic AI gateway (`packages/ai`):** Every model call passes through one server module (paid-tier Gemini AI Studio key by default, with pluggable provider adapters for DeepSeek, OpenAI, and Anthropic) that handles structured output, prefix caching, usage/cost logging (`usage_event`), and hard daily spend caps per environment and route.

---

## Repository structure

```text
apps/
  web/          Next.js App Router app, APIs, TipTap/Yjs editor, MCP server (/mcp)
  sync/         Hocuspocus 4 WebSocket sync server
  jobs/         Cloud Tasks & Cloud Scheduler HTTP job handlers
  extension/    Chrome MV3 extension (Gmail, LinkedIn, X)
packages/
  core/         Pure domain logic: rubric loader, Zod contracts, help/graduation
                state machine, AES-256-GCM envelope crypto, shared doc schema
  ai/           Model-agnostic AI gateway, prompt loader/lock, budget enforcement
  db/           Drizzle ORM schema, additive migrations, db.forUser(userId) repos, seed
rubric/         Anti-slop & ESL rules and genre packs as YAML data
prompts/        Versioned prompts (<route>/v<N>.md) + prompts.lock.json
evals/          Eval harness, datasets, Hydrogen judge, result cache
docs/           Vision, architecture, briefs (01–07), visual design (docs/design/),
                data model, eval reports, Kiro usage log
infra/          Cloud Run / Cloud Build deployment configs
scripts/        Guarded gcloud deploy scripts and Kiro hook scripts
.kiro/          Steering rules, hooks, skills, custom agents, and specs
```

---

## Tech stack

| Layer | Choice |
|---|---|
| Web & UI | Next.js 16 (App Router), React 19, TypeScript 6 (strict), Tailwind CSS 4 |
| Editor & Sync | TipTap / ProseMirror, Yjs 13.6, `y-indexeddb`, Hocuspocus 4 |
| Database | Neon Postgres (`ap-southeast-1`) + `pgvector`, Drizzle ORM 0.45 |
| Auth & Email | Auth.js (`next-auth@5`: Google OAuth + Resend magic link) |
| AI & Evals | Gemini 4 Neon via `@google/genai` (paid-tier AI Studio key), Gemini 4 Hydrogen (eval judge), pluggable provider adapters |
| Hosting & Security | Google Cloud Run (`asia-southeast1`), Cloud Build, Artifact Registry, Cloud Tasks, Cloud Scheduler, Cloud KMS, Secret Manager |
| MCP & Extension | Official MCP TypeScript SDK (Streamable HTTP), Chrome Manifest V3 |
| Quality & Observability | Vitest 5, `fast-check` 4 (property-based testing), Playwright 1.65, ESLint 9, Sentry |

---

## Privacy & security guarantees

- **Zero training on user writing:** Paid-tier API keys only across all environments; API keys never reach the browser or Chrome extension.
- **Encrypted at rest with crypto-shredding:** Document text and revisions use per-user data keys (AES-256-GCM) wrapped by Cloud KMS, bound via AAD (`user_id|table|column|row_id`). Deleting an account destroys its `user_key`.
- **Defense-in-depth isolation:** Every table carries `user_id`; application code accesses data only through `db.forUser(userId)`, backed by Postgres Row-Level Security (RLS).
- **No document text in telemetry:** Logs, analytics, and Sentry events strip document content.
- **Prompt injection resistance:** User drafts are always passed as delimited data, never instructions, and verified in evals.

---

## Local development

### Prerequisites
- Node.js `>= 24` (see `.nvmrc`)
- `pnpm` `9.15+`
- Local Postgres with `pgvector` (or a Neon dev branch)
- A paid-tier Gemini AI Studio key (free-tier keys are disallowed to protect user data)

### Setup
```bash
pnpm install
cp .env.example .env.local
# Fill in DATABASE_URL, AUTH_SECRET, GEMINI_API_KEY, LOCAL_KEK_BASE64, etc.

pnpm db:migrate
pnpm seed
pnpm --filter @inkwise/web dev
```

### Verification & scripts
```bash
pnpm gate          # typecheck → lint → unit & property tests → build → Playwright e2e
pnpm typecheck     # workspace TypeScript check
pnpm lint          # ESLint (--max-warnings 0)
pnpm test          # Vitest unit + fast-check property tests
pnpm test:rubric   # rubric & prompt schema checks
pnpm test:help     # help-level & graduation property tests
pnpm build         # build all workspaces
pnpm e2e           # Playwright tests (375 px & 1440 px viewports)
pnpm eval <name>   # run AI eval suite (add --smoke for 10-item fast run)
```

---

## Built with Kiro (Spec-Driven Development)

All application code is built in the **Kiro IDE** using serial **Spec-Driven Development** (one spec per brief in `docs/briefs/01–07`). Static visual design tokens and screen references live in `docs/design/` and are never imported directly by app code.

Every Kiro feature in `.kiro/` has an active job in the workflow:

- **Steering (`.kiro/steering/`):** All 4 inclusion modes — `always` (`product.md`, `tech.md`, `structure.md`, `spec-standards.md`), `fileMatch` (`editor-sync.md`, `ai.md`, `db.md`, `ui.md` referencing `docs/design/` via `#[[file:...]]`, `extension.md`, `mcp-server.md`), `auto` (`evals.md`, `prompt-writing.md`), and `manual` (`#writeup`, `#demo`).
- **Specs (`.kiro/specs/`):** Requirements (EARS) → Design (contracts, failure modes, PBT correctness properties) → Tasks (vertical slices, required property tests, checkpoints, end-to-end Playwright test).
- **Hooks (`.kiro/hooks/`):** Shell-command hooks blocking `git commit`/`git push`/secret leaks, guarding `gcloud` calls against the wrong GCP account/project, running rubric schema tests and help-level property tests on save, regenerating `docs/data-model.md`, and saving/reloading compaction notes.
- **Skills & Custom Agents (`.kiro/skills/`, `.kiro/agents/`):** Read-only `reviewer` (`/strict-review`) and `privacy-auditor` (`/privacy-audit`) agents with scoped resources, plus `/spec-close`.
- **MCP & Powers:** Context7 (live library docs), Playwright, GitHub, Neon (read-only staging), Google Cloud, Postman, and Inkwise's own MCP server (Spec 06).

---

## Spec roadmap

1. `01-foundation` — Auth, core schema & RLS, envelope encryption, rubric YAML, Suggestion contract, AI gateway, eval harness, CI & staging
2. `02-editor-sync` — TipTap + Yjs + IndexedDB PWA, Hocuspocus sync server, version history, exports
3. `03-copilot` — Timing engine, streaming review API, genre packs, Show me, Ask Inkwise, Write it for me, Reader replay
4. `04-writer-profile` — Background profile jobs, trait classification with evidence, `pgvector` voice retrieval
5. `05-help-graduation` — Help-level & graduation state machine (property-tested), `/progress`, 2-minute practice, weekly summary
6. `06-everywhere` — Chrome MV3 extension (Gmail, LinkedIn, X) and Inkwise MCP server
7. `07-launch` — Landing page with live demo, onboarding, privacy export/delete, admin spend dashboard, judge access

---

## License

[MIT](./LICENSE) © 2026 Shishir Jha
