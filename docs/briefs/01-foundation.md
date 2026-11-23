# Brief 01: Foundation

## Who and why
Everything else plugs into this: accounts, documents, the AI gateway, the rubric, and the
shared contracts every later spec builds against.

## Done when
- Sign in with Google and with email magic link; sign out; delete account (removes all data).
- Data model core: user, document (genre: video or shorts script, blog, social post, novel chapter, short story,
  technical or scientific doc, email; chapters can belong to a book), revision (with origin:
  writer, Show me, or Write it for me),
  suggestion, rule, genre_pack, writer_profile (versioned), skill_state, usage_event.
- **The rubric** lives in the repo as data (rubric/rules.yaml): each rule has an id, the
  category (idea, specificity, repetition, reader, readability, correctness), what it means,
  signs of breaking it, how to explain it, and a short lesson. It includes the grammar and
  usage mistakes common among writers whose first language isn't English. Written in our own words.
  A test checks the file's shape.
- **The Suggestion contract** (docs/contracts/suggestion.md): every review returns
  suggestions in one shape: id, revision, text range, rule id, severity, explanation, a
  rewrite (optional), help level, and evidence. Specs 03–06 build against it.
- **AI gateway**: one server module every AI call goes through. It handles the model call,
  prompt caching, streaming, timeouts, retries, structured outputs and refusals, and writes
  a usage_event (tokens, cost, latency, route) for every call. The default model is
  Gemini 4 Neon; the gateway stays model-agnostic, so evals can compare models.
- **Eval harness**: `npm run eval -- <name>` runs a dataset against a route 3 times and
  writes pass rates, cost and latency to docs/evals/<name>/<date>.md. One sample eval included.
- Gates, CI, staging, and seed data (a heavy user with 300 documents, a 60,000-word book,
  and 3 months of history).

## Rules and edge cases
- Every query is scoped to the signed-in user; a test proves user A can't read user B's data.
- Document text is encrypted at rest. Logs never contain document text.
- AI provider down or slow: the editor keeps working; suggestions show "will retry".

## Out of scope
The editor UI (02) and the review itself (03).
