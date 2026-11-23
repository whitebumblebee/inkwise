# Inkwise: design handoff for a coding agent

You are implementing Inkwise's UI from a finished visual design. Build it in the app's own stack
(Next.js + TipTap). Do **not** copy code from `prototype/`: it is static HTML exported from a design
canvas, useful only for measuring spacing, sizes and copy.

## Read first

1. `docs/design/README.md`: principles, UI copy tone, do's and don'ts
2. `docs/design/tokens.css`: all colours, type, spacing, radius, motion for light and dark
3. `docs/design/components.md`: every component's anatomy, states, behaviour and accessibility

## Screens

| Route | Design | Widths exported | Brief |
|---|---|---|---|
| `/` landing | `screens/landing-1440.png`, `landing-375.png` | 1440, 375 | 07 |
| `/write` library | `screens/library-1440.png`, `library-375.png` | 1440, 375 | 02 |
| `/write/[docId]` suggestion open | `screens/write-doc-1440.png`, `write-doc-375.png` | 1440, 375 | 02, 03 |
| `/write/[docId]` Show me revealed | `screens/write-doc-show-me-1440.png` | 1440 | 03 |
| `/write/[docId]` reject + why chips | `screens/write-doc-reject-why-1440.png` | 1440 | 03 |
| `/write/[docId]` on phone (bottom sheet) | `screens/write-doc-phone-390.png` | 390 | 02, 03 |
| Design foundations | `screens/foundations-1440.png` | — | all |
| Component sheet | `screens/components-1440.png` | — | all |

Not designed yet (coming before spec 04): profile, `/progress`, `/history/[docId]`, settings,
onboarding, extension popover, dark-theme screens. Until then, compose them from the tokens and
components; don't invent new colours or card styles.

## Layout rules

- Pages are fluid with a max-width container: landing 1280 px (sections 1180), library content 1060,
  editor area 1408 with the draft column `flex: 999 1 560px` and the Inkwise panel `flex: 1 1 360px; max-width: 420px`.
- Below ~960 px the Inkwise panel drops under the draft; on phones it becomes the bottom sheet.
- The landing nav collapses into a menu button below 640 px.
- Touch targets ≥ 44 px. Real buttons, links, inputs with labels.

## Behaviour that the design depends on

- **Timing:** grammar after a sentence ends (end punctuation + ~1.5 s pause), style when the writer
  leaves a paragraph or pauses 4+ s, ideas/structure/reader replay only on Review (⌘↵). Gentle is the default mode.
- **Never** show an underline or card for the sentence that holds the cursor.
- Suggestion cards render by help level (pointer → hint → question → mastered), as in components.md §5.
- Show me is hidden until asked at levels 1–3. Show me and suggestions never add claims that aren't in the draft.
- "Write it for me" text is always labelled "Written by Inkwise" and kept out of progress.
- Offline is a calm state (amber, never red). Saving never blocks typing.

## Definition of done for any UI task

- Uses only tokens from `tokens.css`; works in light and dark.
- Matches the PNG at 1440 and 375 within a few pixels of spacing; copy matches unless the brief changed it.
- Every state in components.md for that component is implemented (default, hover, focus, loading, empty, error, disabled where relevant).
- Keyboard-operable; contrast ≥ 4.5:1 for text; reduced motion respected.
- A checkpoint screenshot is placed next to the design PNG.

## Source

Editable canvas in Claude Design: https://claude.ai/artifact/6nqgh4kutK5FczNnRWMDXr
If the design changes, it is re-exported into `docs/design/`; then update tokens and components to match.
