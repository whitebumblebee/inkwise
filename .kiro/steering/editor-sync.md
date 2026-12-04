---
inclusion: fileMatch
fileMatchPattern: ["apps/web/src/editor/**", "apps/sync/**"]
---

# Editor and sync: rules and pitfalls

Check TipTap, Yjs, y-prosemirror, y-indexeddb and Hocuspocus docs through Context7 before
writing code against them. Hocuspocus is v4: the v3 examples on the web are wrong.

## The rules

- **Local first.** Every edit goes to the Yjs document and IndexedDB (y-indexeddb) before
  any network call. Typing never waits on the network, the AI or a React re-render.
- **Keystroke budget 16 ms** on a mid-range Android phone. No work in ProseMirror
  `dispatchTransaction` that scales with document length. Decorations for suggestions are
  mapped through transactions (`DecorationSet.map`), never rebuilt per keystroke.
- **One Yjs document per draft or chapter**, never one per book. A 60,000-word book is
  many documents.
- **Garbage collection stays on** (`gc: true`). Version history stores full encoded state
  copies (`Y.encodeStateAsUpdate`) at snapshot time; never use `Y.snapshot`, which needs
  `gc: false`. Restore applies a forward edit and creates a new version.
- **"Synced" means the server stored it.** The badge shows "Saved · works offline" until
  the server confirms the store for the current state vector; offline is amber, never red.
- **Never discard local state** on sign-out, expired session or a deleted document.
  Unsynced edits are exported or kept as a copy, with a specific message.
- Ask for persistent storage (`navigator.storage.persist()`) on first run; warn when it is
  refused and there are unsynced changes (iOS Safari evicts after 7 days without use).

## Suggestion anchoring (the Frankenstein seam)

- Suggestions live in Postgres, not in the Yjs document. Each stores `anchor_from` and
  `anchor_to` as encoded Yjs relative positions plus `quote_hash`.
- At request time record a relative position for the paragraph start and keep the text sent.
- The model returns an exact `quote` (+ occurrence index), never character offsets. On
  response, resolve the paragraph start, find the quote in the current paragraph nearest
  the expected offset, then create relative positions with y-prosemirror's
  `absolutePositionToRelativePosition`. If the quote is gone, drop the suggestion.
- On every render, an anchor whose text no longer hashes to `quote_hash` is stale: hide it
  and re-review that span. A position that can't resolve yet (items not synced) is hidden,
  never drawn in the wrong place.
- **The cursor rule:** a render-time filter hides any suggestion overlapping the sentence
  that holds the selection. It is a pure function in `packages/core` with property tests.
- TipTap v3 emits extra attributes (`orderedList.type`; `link` `target`/`rel`/`class`) that the
  shared Doc_Schema (`packages/core/src/doc`) rejects, so spec 02 must configure TipTap to drop
  them or extend the schema deliberately.
- AI-written text carries the `inkwiseOrigin` mark (`write_for_me` | `show_me`) so the label
  survives edits and sync.
- Accepting a rewrite is one transaction with its own undo step (y-prosemirror UndoManager,
  tracked origin), so ⌘Z restores the writer's words.

## Hocuspocus (apps/sync)

- v4 constructor: `new Server({ port, extensions, debounce, maxDebounce, unloadImmediately,
websocketOptions })`. `onStoreDocument` receives `lastContext`, not `context`.
- `onAuthenticate`: verify the document JWT (issued by apps/web, ≤ 5 min, bound to one
  docId and user). Reject anything else. Re-check ownership through `db.forUser`.
- `onLoadDocument` / `onStoreDocument`: decrypt / encrypt with `@inkwise/core/crypto`.
  Plaintext exists only in memory.
- Store immediately when the last connection to a document closes; call `server.destroy()`
  on SIGTERM (it flushes pending stores). Cloud Run gives about 10 s.
- Use the `onRequest` hook for `/health` (not `/healthz`: Cloud Run reserves paths ending
  in `z`); reject with an empty error to stop the default
  response.
- Never log document names that reveal titles, document content, or Yjs updates.
- Session end (last disconnect or 5 min idle) enqueues a Cloud Task named
  `doc-{id}-session-{n}` so retries and duplicates collapse.

## Tests that must exist

- Two devices editing the same document offline, then reconnecting, end with both changes
  and no lost text (Playwright, two browser contexts, network toggled).
- Property tests: anchors survive edits outside their range; an anchor never points at
  different text; anchors survive concurrent edits merged from two Y.Docs; merge order
  doesn't change the result.
