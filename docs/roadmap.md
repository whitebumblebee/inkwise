# Roadmap

One Kiro spec per brief, in file-name order (`.kiro/specs/<NN>-<name>/`). Deadline: 4 December 2026.
Status: **not started** · **in progress** · **checkpoint** (waiting for the product owner) · **done**.

| # | Spec | Brief | Status | Notes |
|---|---|---|---|---|
| 0 | Session 0: Kiro setup and repo skeleton | — | done (23 Nov) | Steering, hooks, skills, agents, MCP, skeleton, gates, CI, staging. See KIRO_LOG. |
| 01 | Foundation | `briefs/01-foundation.md` | not started | Also owns (Session 0 decision): the shared ProseMirror document schema in `packages/core/src/doc`, and the signup cap + waitlist (`SIGNUP_CAP`, 200). Builds on the skeleton's gateway, crypto, seed and eval harness. |
| 02 | Editor and sync | `briefs/02-editor-and-sync.md` | not started | Needs a `/history/[docId]` design, or composes it from tokens and flags it. |
| 03a | Copilot core | `briefs/03-copilot.md` (genre packs, timing engine, grammar and style review, cards, Show me, reject reasons, cost meter) | not started | Session 0 split of brief 03. Decides the grammar models offered to writers (Neon, Hydrogen, others) by eval. |
| 03b | Copilot assist | `briefs/03-copilot.md` (intent, Ask Inkwise, Write it for me, reader replay) | not started | |
| 04 | Writer profile | `briefs/04-writer-profile.md` | not started | Profile, /progress and other screens are designed by 27 Nov. |
| 05 | Adaptive help and progress | `briefs/05-adaptive-help-and-progress.md` | not started | The help state machine skeleton exists in `packages/core/src/help`; spec 05 documents and finalises the thresholds. |
| 06 | Everywhere | `briefs/06-everywhere.md` | not started | LinkedIn first, then Gmail, then X. Submit to the Chrome Web Store as soon as LinkedIn works. |
| 07 | Launch readiness | `briefs/07-launch-readiness.md` | not started | Load balancer + `inkwise.io` domains land here. |

## Cut order if we fall behind
1. Spec 07's SaaS and payment parts (admin cost page polish, plans).
2. Spec 05's optional practice and weekly summary.
3. X in spec 06.
4. Full-text search (already deferred; titles only).
