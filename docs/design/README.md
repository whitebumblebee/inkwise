# Inkwise design

The visual design for Inkwise, made in Claude Design and exported here for Kiro.
Everything in the app is built from this folder; nothing here is imported by the app.

## What's in this folder

| Path | What it is | How Kiro uses it |
|---|---|---|
| `README.md` | Principles, UI copy tone, do's and don'ts (this file) | Steering `ui.md` loads it |
| `tokens.css` | CSS variables for light and dark themes, plus the six underline classes | Steering `ui.md` loads it; copy it into the app's global CSS |
| `components.md` | Each component: anatomy, states, behaviour, accessibility | Steering `ui.md` loads it |
| `handoff.md` | The handoff brief for a coding agent: screens, routes, priorities | Paste or `#[[file:]]` it in spec sessions |
| `screens/*.png` | One PNG per screen per width (2× scale) | Drag into spec chats; compare at checkpoints |
| `prototype/*.html` | Static HTML of each screen, for reference only | Open in a browser to inspect spacing; never import |

Source canvas (editable): https://claude.ai/artifact/6nqgh4kutK5FczNnRWMDXr

## Principles

1. **Calm paper, one red pen.** Cream paper, warm ink, and red only for the single action that
   matters on a screen (Start writing, I'll fix it). Red is the teacher's pen, never decoration.
2. **The draft is the hero.** The editor is a white sheet on warm paper, in a reading serif at 20 px
   with 1.8 line height and at most about 68 characters a line. Chrome stays quiet around it.
3. **Point, don't rewrite.** Suggestion UI leads with what's wrong and how to fix it yourself.
   Inkwise's own wording is behind "Show me", in a dashed box, always labelled.
4. **Colour never works alone.** Each suggestion category has its own colour *and* its own
   underline style (dotted, dashed, double, solid, highlight, wavy).
5. **Help visibly fades.** A level-1 card is rich; level 2 is a line; level 3 is a question;
   mastered is a dark card that says so. The card itself shrinks as the writer grows.
6. **Never interrupt the sentence.** No underline, card or animation appears in the sentence
   the cursor is in.

## Type

- **Fraunces** (display): headlines, suggestion titles, the wordmark. Weight 600, tracking −2%.
- **Literata** (reading): the draft, quoted sentences, Show me text, reader replay quotes.
- **DM Sans** (interface): everything else. Overline labels are 13 px, 600, uppercase, 0.06–0.1em tracking.

## Tone of UI copy

- Speak like a good editor sitting beside the writer: short, warm, direct. Second person.
- Name the problem in plain words, then ask or suggest. "'Very good' doesn't let the viewer see
  anything" rather than "Vague language detected".
- Quote the writer's own words back to them in the lesson.
- Buttons are first person from the writer: **I'll fix it**, **Show me**, **Not now**, **It's my style**.
- No exclamation marks, no emoji, no "AI-powered", no scores shouted at the writer.
- When Inkwise can't do something honestly, say so: "I can only trim. The detail has to come from you."

## Do

- Use tokens from `tokens.css`; never hard-code a hex in a component.
- Keep touch targets ≥ 44 px; real `<button>`, `<a>`, `<input>` + `<label>` everywhere.
- Keep body text at 4.5:1 contrast or better in both themes.
- Label every Inkwise-written passage ("Written by Inkwise") in the doc and in history.
- Collapse the landing nav into a menu button below 640 px (the 375 px export shows the raw wrap;
  build the collapsed version).

## Don't

- No gradient washes, glassmorphism, left-border-only cards for content, or emoji icons.
- No streaks, points or leaderboards (out of scope by product rule).
- Don't show Inkwise's rewrite before the writer asks for it at help level 1–3.
- Don't use red for correctness underlines; correctness is magenta-rose so it never reads as the main action.
- Don't animate while the user is typing; respect reduced motion.
