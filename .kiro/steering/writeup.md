---
inclusion: manual
---

# Turning KIRO_LOG into the Devpost write-up (#writeup)

Inputs: `docs/KIRO_LOG.md` (raw entries), `docs/kiro-usage.md` (evidence table),
`docs/evals/**` (numbers), `docs/roadmap.md`, `docs/vision.md` (Frankenstein section).
Output: `docs/writeup.md`. The product owner edits and submits it.

## Order (the judges' list, Frankenstein first)
1. **The Frankenstein argument** (≤ 150 words): the five parts that don't naturally fit
   (a forgetful LLM, a long-lived writer profile, a deterministic CRDT, an extension inside
   other companies' editors, an MCP server) and the seam where they meet: AI suggestions
   anchored to words that keep moving on two devices.
2. **What it does**, with the demo video link and the staging/production URL.
3. **How we used Kiro**, one section per judged item, each with what it did, why it mattered,
   and a concrete example from the log (file path, task id, numbers):
   specs, property-based tests, hooks, steering, MCP, custom agents, powers, the IDE.
   Use the rows of `docs/kiro-usage.md`; every claim needs its evidence link.
4. **Honest failures**: what broke, what we cut, what a hook or a test caught. Copy the
   "what is NOT done" lines from the log; don't soften them.
5. **Numbers**: eval results per route (threshold vs actual), cost per 1,000 words,
   latency p50/p95, test counts, judge calibration agreement.
6. **What's next.**

## Rules
- Plain language, short sentences, no superlatives, no "revolutionary". Numbers over adjectives.
- Quote at most a line or two from the log; summarise the rest.
- Every number has its source file. If a number isn't in a file, leave it out.
- Mention the hackathon by name for the blog prize version: "Kiroween Hackathon 2026".
- The social post starts with #KiroweenHackathon26.
- No user writing appears in the write-up except the creator's own demo draft.
