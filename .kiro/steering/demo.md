---
inclusion: manual
---

# The demo (#demo)

Under 3 minutes. Recorded at 1440 px on the production URL, with the phone shots at 390 px.

## The script
| Time | Beat | What's on screen | What must be true first |
|---|---|---|---|
| 0:00–0:15 | The problem | A generic AI-polished script vs the creator's real voice | Landing page (07) |
| 0:15–0:55 | Pointers, fixed by the writer | Creator's real draft in /write/[docId]; a grammar underline after a sentence ends; a specificity card at level 1; the creator fixes it; "Fixed by you" | 02, 03a |
| 0:55–1:20 | Show me in their voice | Show me on one card; "Inkwise's version · in your voice"; traits used; reject → "It's my style" | 03a, 04 |
| 1:20–1:50 | Help fades over weeks | /progress on the seeded account: level 1 → hint → question → mastered; habits fading; graduation moment in Shorts scripts | 05 |
| 1:50–2:15 | Offline, two devices | Phone offline edits + laptop edits merge, nothing lost; underline stays on its words | 02 |
| 2:15–2:35 | The extension in LinkedIn | Same suggestions in the LinkedIn post box | 06 |
| 2:35–2:55 | The MCP server in another AI tool | Another tool calls review_draft and get_voice_profile | 06 |
| 2:55–3:00 | Close | URL, "your voice, until you don't need us" | — |

## The seeded demo account
- `demo@inkwise.io` (judge account: `judge@inkwise.io`), created by `pnpm seed --profile demo`.
- 6 weeks of history, **clearly labelled as seeded** in the UI ("Seeded history for the demo"),
  ending in one graduated genre (Shorts scripts).
- The creator's real profile is built in the app from their own writing (brief 04), never seeded.
- The heavy user (`heavy@inkwise.test`, `pnpm seed --profile heavy`): 300 documents, a
  60,000-word book, 3 months of history; used for performance checks, not the video.
- Re-seeding never touches real accounts: the seed refuses to run against `production`
  unless `--profile demo|judge` and `SEED_CONFIRM_PRODUCTION=yes` are both given.

## Before recording
- Run `pnpm gate` and the full evals; paste the numbers into the write-up.
- Clear the AI cap for the demo account's day or raise it in config for that day.
- Reset the demo document to its starting revision (named version "Demo start").
- Check the extension build loaded in Chrome is the one in the release notes.
