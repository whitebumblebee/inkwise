# Inkwise: vision

## What it is
**Own your ink. Skip the slop.**

A **writing copilot** that learns **how you think and write**. It helps you write correct,
clear English that anyone can understand, in **your own voice**, without generic AI slop.
It teaches you the rules of the language as you go, and shifts from active coach into a
quiet personal editor as your craft grows.

## Who it's for
People who write for a living or for their work, many of them in English as a second
language, starting in India:
- **Content creators:**
  - scripts for videos and shorts
  - blogs, both technical and non-technical
  - posts on X, Instagram and LinkedIn
- **Authors:** novels and short stories.
- **Knowledge workers** (engineers, scientists, analysts):
  - design docs, reports and papers
  - documentation
  - emails

They want to write better *as themselves*, not sound like everyone else's AI, and stop
pasting their drafts into generic chat apps.

## The problem
- AI chat tools make writing correct but generic. Everyone ends up sounding the same,
  and the writer learns nothing.
- **AI slop** isn't about em-dashes. It's text without real ideas in it. Its signs are
  too many adjectives, fancy words with no specific opinion, and the same point made
  several ways.
- Good writing is written from the reader's point of view. It's easy to follow, it makes
  the reader pause and think, and it puts little load on the reader's mind.
- Grammar checkers fix the same mistakes forever, so the writer never improves.

## How Inkwise works
1. **The rules.** One rubric drives every check:
   - is there a real idea
   - is it specific
   - is it said once
   - is it written for the reader
   - is it easy to read
   - is the English correct, including the mistakes common among writers whose first
     language isn't English

   Every rule comes with a **short lesson**. A general-purpose LLM applies the rubric.
2. **Genres.** Each kind of writing has its own pack of rules, allowances and limits:
   - video and shorts scripts
   - blog posts
   - social posts
   - fiction
   - technical and scientific writing
   - email

   A script is written for the ear, a short story for immersion, and a design doc for
   a decision.
3. **Intent first.** "What should the reader think or do after reading this?" Inkwise
   checks the draft against that sentence. **Reader replay** shows what a reader actually
   takes away.
4. **Guide first, write only if you ask.** A suggestion tells you what's wrong, which
   rule it breaks, and *how* to fix it yourself.
   - **Show me** reveals how Inkwise would write that sentence, in your voice.
   - **Ask Inkwise** is a chat about your draft ("Is this too formal for my manager?").
   - **Write it for me** drafts a whole piece in your voice when you really want that.
     It always suggests trying it yourself first, and labels what it wrote.
5. **At the right moment.** Suggestions never interrupt mid-sentence:
   - grammar after a sentence ends
   - style when you leave a paragraph
   - ideas and structure only when you ask

   Three modes: Focus, Gentle (the default) and Coach.
6. **It learns you as you write.** No samples needed (you can add some if you want). A
   **writer profile** builds from what you write and how you react to suggestions:
   - **how you think:** how you build an argument, the opinions you return to
   - **how you write:** vocabulary, rhythm, phrasing

   Each trait is marked as a **strength** (Inkwise uses it in suggestions), **your voice**
   (kept), or **a habit to change** (Inkwise helps you drop it over time). You can read the
   profile and correct it.
7. **Coaching fades; your editor stays.** For each rule, coaching steps down from a pointer
   with the rewrite available, to a hint, to just a question. When you master every core rule
   in a genre, you **graduate** in it. From there, Inkwise becomes a quiet proofreader and
   on-demand editor you keep beside your drafts. If an old habit comes back, coaching for that
   rule returns quietly.
8. **Progress you can see.** Your habits fade and your skills grow over weeks, with your
   own before-and-after sentences as proof.
9. **Write anywhere.**
   - an offline-first editor that syncs across devices
   - a browser extension inside Gmail, LinkedIn and X
   - an MCP server so other AI tools can write in your voice and follow your rules

## Rules of the product
- **Your voice stays yours.** A suggestion that doesn't sound like you is a failed suggestion.
- **Teach, don't take over.** Inkwise guides first. Its own writing appears only when you
  ask, and is always labelled.
- **Never add ideas you didn't have,** except in "Write it for me", where you asked it to.
  Suggestions and "Show me" keep your claims, facts and opinions.
- **Explain every change.** A suggestion with no reason teaches nothing.
- **Private by default.** Your writing is never used for training, is encrypted at rest,
  and can be exported or deleted at any time.
- **Every AI judgement is checked by an eval** before it reaches users.

## Kiroween: why it's Frankenstein
Inkwise stitches together parts that don't naturally fit:
- **An LLM**, which is probabilistic and forgets everything between calls.
- **A long-term writer profile**: a model of one person that persists and changes over months.
- **A conflict-free sync engine (CRDT)**, which is deterministic and offline-first. It has
  to keep AI suggestions attached to the right words while text changes on two devices.
- **A browser extension** that works inside other companies' editors (Gmail, LinkedIn, X).
- **An MCP server** that lets other AI tools borrow your voice and rules.

Together they make something none of them can be alone: an AI editor that helps you own
your ink, master clear English, and skip the slop — shifting from coach to quiet editor as
you grow.

## Business
- **Now:** the Kiroween 2026 entry (Frankenstein), due 4 December 2026. Also enter Ghost of
  Kiroween Past, Best Demo, the blog prize and Social Blitz.
- **Later:** a SaaS for individual writers on a monthly plan, with a cheaper
  proofreading tier for graduates, then teams. AI cost per user is metered from day one
  and must stay well under the price.

## What "working" means
- In a 3-minute demo, the creator's real draft becomes clearly better, mostly through
  fixes the creator made after Inkwise's pointers, and still sounds like them.
- Over seeded weeks of history, help visibly fades, habits disappear, and a genre is graduated.
- Typing never lags; suggestions appear at the right moment; offline editing never loses a word.

## Out of scope
- Song lyrics (copyright makes training and eval data a problem).
- Plagiarism checks.
- Writing in languages other than English.
- Native mobile apps (the PWA covers phones).
- Team features.
