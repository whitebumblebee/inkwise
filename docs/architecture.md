# Inkwise: intended architecture

This is the planned shape. Kiro checks it and proposes changes in Session 0 Step 2. After
approval, Kiro keeps the real version in the repo's README and `docs/data-model.md`.

## The pieces

```
 Browser (installable PWA)                     Google Cloud Run
 ┌──────────────────────────────┐        ┌─────────────────────────────────────┐
 │ Next.js UI                   │  HTTPS │ apps/web   (web service)            │
 │ TipTap editor + Yjs document  │──────▶│  pages, auth, review API (streams),  │
 │ IndexedDB copy (offline)     │        │  Ask Inkwise, Write it for me,      │
 │ Suggestion layer (anchors)   │        │  reader replay, profile, progress,  │
 │ Timing engine (when to ask)  │        │  admin, MCP server (spec 06)        │
 └──────────────┬───────────────┘        └──────────────┬──────────────────────┘
                │ WebSocket (Yjs updates)               │ packages/ai gateway
                ▼                                       ▼
 ┌──────────────────────────────┐        ┌─────────────────────────────────────┐
 │ apps/sync  (web service)     │        │ Gemini 4 Neon (AI Studio key)       │
 │ Hocuspocus: merges and       │        │ Gemini 4 Hydrogen (eval judge)      │
 │ relays edits between devices │        │ usage_event per call, daily cap     │
 └──────────────┬───────────────┘        └─────────────────────────────────────┘
                │ saves document state, queues jobs
                ▼
 ┌──────────────────────────────┐        ┌─────────────────────────────────────┐
 │ Neon Postgres + pgvector     │◀──────▶│ apps/jobs (called by Cloud Tasks)   │
 │ users, documents, Yjs state, │        │ jobs: profile updates,              │
 │ revisions, suggestions,      │        │ help levels, version snapshots,     │
 │ profile versions, help       │        │ weekly summary (Cloud Scheduler)    │
 │ levels, usage, embeddings    │        └─────────────────────────────────────┘
 └──────────────────────────────┘
 Chrome extension (Gmail, LinkedIn, X) and other AI tools (MCP) → apps/web APIs
 Email: Resend.  Errors: Sentry (no document text).
```

## What the sync server is for
Inkwise promises that **offline editing never loses a word**, on any device.
- Each document is a **Yjs document** (a CRDT). Every edit is a small update that can be
  merged in any order, and the result is always the same on every device.
- In the browser, edits are saved to IndexedDB at once, so the app works with no network.
- **apps/sync (Hocuspocus)** is the meeting point. Each device sends its updates over a
  WebSocket, and the sync server:
  1. merges them
  2. sends them to the user's other open devices
  3. saves the merged state to Postgres
  4. tells the worker a writing session ended
- Without it, two devices editing offline would overwrite each other ("last save wins"),
  and words would be lost.
- It also keeps **suggestions attached to the right words**. Suggestions are anchored with
  Yjs relative positions, so an underline stays on its phrase while text changes around
  it, even when that text was typed on another device.

The sync server is a separate service because it holds many open connections for a long
time, while the web app is made of short requests. Cloud Run supports WebSockets, with
one always-on instance for sync and clients that reconnect when a connection times out.

## One suggestion, end to end
1. You type. The editor updates the Yjs document, IndexedDB and the sync server at once,
   with no AI involved.
2. You finish a sentence (end punctuation plus a pause), or you leave a paragraph. The
   **timing engine** sends only the changed sentence or paragraph, with some context, to
   the review API.
3. **apps/web** builds the prompt from cached parts: the rubric, the genre pack, your
   profile, your help level per rule, and a few examples from your own writing (pgvector).
   It calls Gemini 4 Neon through the gateway, which records cost and enforces the cap.
4. Gemini returns **Suggestions** in a fixed structure (the Suggestion contract). These are
   checked: no invented claims, and a level of help that matches your skill level.
5. Suggestions stream back. The editor anchors each one to its words and shows a quiet
   underline.
6. You fix it yourself, open **Show me**, accept, edit or reject. Each action is recorded.
7. When the session ends, **apps/jobs** (through Cloud Tasks) updates your help levels (did you fix it
   yourself?) and your writer profile (new traits, with evidence), as new versions.

## Where each brief lands

| Brief | Builds |
|---|---|
| 01 foundation | Repo, auth, data model, the rubric and genre data, contracts, the AI gateway, the eval harness, Cloud Run staging |
| 02 editor and sync | TipTap + Yjs + IndexedDB + PWA, apps/sync, version history, exports |
| 03 copilot | Timing engine, review API, genre packs, Show me, Ask Inkwise, Write it for me, reader replay |
| 04 writer profile | Profile jobs in apps/jobs, trait classification, pgvector voice examples |
| 05 help and progress | The help-level and graduation state machine, /progress, weekly summary |
| 06 everywhere | Chrome extension, MCP server |
| 07 launch | Landing, onboarding, privacy, admin cost page, limits, judge account |

## How it gets built
- **You** make the design (Claude Design, exported to `docs/design/`) and the eval data,
  and you approve every spec phase and checkpoint.
- **Kiro** turns each brief into a spec (requirements → design → tasks) and builds it task
  by task, following steering, hooks and gates. The specs run serially, 01 to 07.
- **Claude (here)** reviews the Session 0 proposal and helps with judgement calls, the
  demo and the write-up.
