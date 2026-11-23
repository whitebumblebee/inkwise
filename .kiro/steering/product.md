---
inclusion: always
---

# Inkwise: product

Source of truth: `docs/vision.md` (read it when a task touches product behaviour). This
file is the short version every task needs.

## What it is

**Own your ink. Skip the slop.** A writing copilot that learns how one person thinks and
writes, helps them write correct, clear English in their own voice without AI slop, teaches
the rules of the language, and shifts from active coach into a quiet personal editor as
their craft grows. A paid SaaS for individual writers; also our Kiroween 2026 entry
(Frankenstein).

## Users

Writers who write for a living or for work, many with English as a second language,
starting in India:

- content creators: video and shorts scripts, blogs, posts on X, Instagram, LinkedIn
- authors: novels (chapters grouped into books) and short stories
- knowledge workers: design docs, reports, papers, documentation, email

## The rules of the product (a change that breaks one is a bug)

1. **Your voice stays yours.** A suggestion that doesn't sound like the writer has failed.
2. **Teach, don't take over.** Suggestions point to the fix. Inkwise's own wording appears
   only behind Show me or Write it for me, and is always labelled "Written by Inkwise".
3. **Never add ideas the writer didn't have**, except in Write it for me. Suggestions and
   Show me keep the writer's claims, facts and opinions.
4. **Explain every change.** Every suggestion names its rule and how to fix it.
5. **Never interrupt the sentence.** Grammar after a sentence ends, style when the writer
   leaves a paragraph, ideas and structure only on Review. Nothing appears in the sentence
   that holds the cursor.
6. **Help fades.** Per rule and per genre: pointer → hint → question → mastered. Graduation
   per genre switches Inkwise to proofreading. Relapse brings help back for that rule only.
   Revealed or AI-written text never counts towards mastery.
7. **Private by default.** Writing is never used for training, is encrypted at rest, never
   appears in logs, and can be exported or deleted at any time.
8. **Every AI judgement is checked by an eval** before it reaches users.
9. **Never lose a word.** Offline editing on any device, merged without loss.

## The one rubric

Every check comes from `rubric/rules.yaml`: is there a real idea, is it specific, is it said
once, is it written for the reader, is it easy to read, is the English correct (including
mistakes common among writers whose first language isn't English). Each rule has a short
lesson. Genre packs (`rubric/genres/*.yaml`) say which rules apply, how strictly, what the
genre allows, and its limits.

## Modes

Focus (nothing until asked), Gentle (default), Coach (everything, sooner).

## Model choice

The writer can choose which model runs grammar suggestions (for example Gemini 4 Neon,
Gemini 4 Hydrogen, or another provider) from the models Inkwise offers for that route. A
model is offered only after it passes that route's eval and its provider's data terms
(no training on prompts) are recorded in `docs/providers.md`.

## Signups

Signup is open but capped by config (`SIGNUP_CAP`, 200 until public launch). Past the cap,
people join a waitlist. Judges and allowlisted emails bypass the cap.

## Out of scope

Song lyrics, plagiarism checks, languages other than English, native mobile apps (the PWA
covers phones), team features (the data model has `workspace_id` so teams can come later),
points, streaks and leaderboards, imitating famous authors, Firefox, Safari and Google Docs
extensions, real-time co-editing with other people, billing and checkout (Stripe later).
If time runs short, SaaS and payment parts are cut first.

## Specs

One spec per brief in `docs/briefs/`, in file-name order. Status: #[[file:docs/roadmap.md]]
