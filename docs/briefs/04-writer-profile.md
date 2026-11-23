# Brief 04: Writer profile (understanding how the user thinks and writes)

## Who and why
The differentiator. Inkwise should guide like a mentor who knows *you*: it keeps your
strengths, respects your voice, and helps you drop your bad habits. That needs a real,
inspectable model of how this person thinks and writes, built without asking them for anything.

## User stories
- I start writing straight away; no samples are required. If I want, I can paste or
  import past writing to speed things up.
- I see Inkwise getting to know me ("6 of 12 traits learned"), and my profile in plain words.
- Each trait is marked as a **strength**, **my voice** or **a habit to change**, with the
  reason. I can move a trait between them ("that's deliberate").
- My profile updates as I write, and as I accept, edit or reject suggestions.
- Suggestions and Show me sound like me; I can see which traits shaped them.

## Done when
- **Learning from in-app writing.** After each writing session, a background job extracts
  traits from new text and from reactions to suggestions. It merges them with evidence
  quotes and a confidence level, and a change log shows what changed and why.
- **Cold start:** with low confidence, suggestions are neutral, not guesses about my voice.
  Grammar and clarity work from the first sentence. Voice-shaped suggestions switch on per
  trait once its confidence passes a threshold.
- The profile has two parts, versioned, each trait with evidence from the user's own text:
  - **How you think:** claim first or story first, use of examples, recurring topics and
    opinions, what you tend to leave unsaid.
  - **How you write:** sentence length and rhythm, vocabulary range, favourite phrases,
    formality per genre.
- **Classification rule (written down and tested):**
  - A trait is a **habit to change** if it breaks a rubric rule for its genre *and* would
    cost the reader (confusion, effort, lost meaning).
  - It's a **strength** if it helps the reader in ways the rubric rewards.
  - Otherwise it's **your voice**.

  Habits feed the help levels (05).
- Accepted, edited and rejected suggestions are the strongest signal. An edit to Show me
  teaches the difference between Inkwise's version and the writer's.
- The user's own changes to the profile always win over inferred traits.
- **Recent writing counts more**, so the profile follows the writer as they grow instead
  of freezing who they were in week 1.
- **Per-genre traits:** a writer who writes differently in fiction and in design docs
  gets separate traits.
- Semantic search over the user's own writing (pgvector) supplies short voice examples to
  suggestions and Write it for me.
- Evals:
  - **voice fidelity:** a blind judge compares Show me rewrites made with and without the
    profile, alongside real samples; the profiled one wins ≥ 80%
  - **profile accuracy:** on 10 synthetic writers built from known traits, the profile
    learned from in-app writing alone recovers ≥ 80% of traits after 3,000 words
  - **classification:** strengths, voice and habits are judged right ≥ 85% on labelled traits
- The demo writer (the creator) has a real profile built in the app from their own writing.

## Out of scope
Imitating famous authors.
