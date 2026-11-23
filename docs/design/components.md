# Inkwise components

Every component lists its anatomy, states, behaviour and accessibility. Values refer to
`tokens.css`. Screens: `screens/`. Static reference HTML: `prototype/`.

States vocabulary used below: **default, hover, focus, active/selected, loading, empty, error, disabled**.
Unless a component says otherwise:
- hover darkens fills (`--ink-accent` → `--ink-accent-hover`) or adds `--ink-sand` behind ghost buttons
- focus is a 3 px `--ink-focus` outline, 2 px offset, on every interactive element
- disabled uses `--ink-line` fill and `--ink-text-muted` text, with no hover
- loading keeps the label and adds a 14 px spinner before it ("Reviewing")

---

## 1. App header (editor)

**Anatomy:** back-to-library (logo mark, 44 px) · doc title (Fraunces 20) · genre chip ("Shorts script ▾") ·
sync badge · mode switch · Review button (⌘↵) · version history icon button.
**Behaviour:** the genre chip opens the context picker. Review runs ideas, structure and reader replay.
**Responsive:** wraps onto two rows below ~1000 px; on phones, mode switch moves into a ⋯ menu and
Review stays visible.
**A11y:** history button has `aria-label="Version history"`; Review shows its shortcut as text.

## 2. Intent bar

**Anatomy:** overline "INTENT" in `--ink-accent` · one sentence in Literata 16 · Edit link.
**States:** *empty* shows "What should the reader think or do after reading this?" with a
**Suggest one** button (Inkwise proposes from the draft; the writer confirms). *Editing* turns the sentence
into an input with Save / Cancel. *Proposed* shows the suggestion in italics with Use it / Change.
**Phone:** collapses to one truncated line; tap expands.

## 3. Editor and toolbar

**Anatomy:** white sheet (`--ink-sheet`, `--radius-page`, `--shadow-page`), 64 px top padding,
horizontal padding `clamp(28px, 6vw, 88px)`; Literata 20/1.8. Formatting toolbar sits above the sheet,
right-aligned: Bold, Italic, Heading, Quote, List, Link (40 px buttons in a 4 px-padded group).
Footer line: word count, spoken-time estimate for scripts, or character count against the genre limit
(X 280, LinkedIn 3,000, Instagram 2,200).
**States:** over the genre limit, the count turns `--cat-correctness` and reads "312 / 280".
Empty doc: placeholder "Start anywhere. Inkwise will wait until you finish a sentence."
**Caret:** 2 px `--ink-accent`.
**A11y:** toolbar `role="toolbar"`, every icon button labelled; the draft is an `article` with a label.

## 4. Suggestion underline

One class per category (`.sg-idea` … `.sg-correctness` in `tokens.css`).

| Category | Colour token | Underline |
|---|---|---|
| Idea | `--cat-idea` | dotted 2.5 px |
| Specificity | `--cat-specificity` | dashed 2 px |
| Repetition | `--cat-repetition` | double 1.5 px |
| Reader | `--cat-reader` | solid 2 px |
| Readability | `--cat-readability` | soft highlight + 1 px solid |
| Correctness | `--cat-correctness` | wavy 1.5 px |

**States:** *default* is the underline only. *Hover* tints the background with the category's `-bg`.
*Active* (its card is open) keeps the tinted background and sets `aria-current="true"`.
*Appearing* draws left to right over `--motion-underline`. Never rendered inside the sentence holding the cursor.
**A11y:** each underlined span is focusable via a "Next suggestion" shortcut (⌥↓); its accessible name
is "Specificity suggestion: really very good and very polished".

## 5. Suggestion card (the core component)

Top border 4 px in the category colour. Overline: category name + help level ("Full help · level 1").

| Help level | Shows | Actions |
|---|---|---|
| **1 · Pointer** | Title (Fraunces 22) naming the problem · what's wrong (DM Sans 15) · **The rule** box (`--ink-lesson`) with a lesson using the writer's own sentence · "Try this:" pointer | **I'll fix it** (primary) · **Show me** · Not now |
| **2 · Hint** | One sentence (DM Sans 17) | More help |
| **3 · Question** | One question (Fraunces 22) | More help |
| **Mastered** | Dark card (`--ink-text` bg): "You've got this one" + the evidence ("fixed it yourself 5 times across 3 days") | none; it's a moment, dismisses itself |

**Show me revealed:** a dashed-border box labelled "Inkwise's version · in your voice" with the rewrite in
Literata 17, an honesty note when Inkwise can only trim, and **Accept · Edit · Reject**.
**Reject:** replaces the actions with "Why? One tap helps Inkwise learn you." and three chips:
**It's my style · It's wrong · Not now**.
**I'll fix it:** closes the card, keeps the underline; when the writer's edit makes the rule pass, the
underline fades out and the card list shows a small "Fixed by you" tick for 2 s.
**Collapsed card** (list below the open one): 4 px left border in category colour, overline + one line; the
whole card is a button that opens it.
**States:** *loading* shows a 3-line shimmer in `--ink-sand`; *error* reads "Couldn't check this
paragraph. Will retry." with no red; *empty list* reads "Nothing to point at. Keep going."
**More help** always steps one level richer for this suggestion only.

## 6. Inkwise side panel tabs

Segmented tabs on `--ink-sand-strong`: **Suggestions · N** | **Ask Inkwise** | **Reader replay**.
`role="tablist"`, arrow keys move between tabs. On phones the panel becomes a bottom sheet (§12).

## 7. Ask Inkwise (chat)

User bubbles: `--ink-text` bg, light text, 14/14/4/14 radius, right-aligned. Inkwise bubbles: `--ink-sand`,
14/14/14/4, left. Input with a 40 px red send button (`aria-label="Send"`).
Answers quote the draft in Literata. Empty state: three starter chips: "Help me start", "Is this too formal?",
"Explain a rule". Streaming shows text arriving; no typing dots.

## 8. Write it for me

Card that first asks **"Want to try it yourself first?"** with **Yes, help me write it** (primary) and
**Just draft it for me** (secondary). If drafted, the text is inserted with a lavender label
"Written by Inkwise" (`--cat-idea-bg` / `--cat-idea`), recorded in history, and excluded from progress.

## 9. Reader replay panel

"What a reader takes away" as an italic Literata quote, then 3 dot-led findings:
green = matches intent, amber = confusion point, magenta = where they'd stop. Each finding links to its
paragraph. *Loading:* streams line by line (target < 8 s). *Error:* "Couldn't replay this draft. Try again."

## 10. Mode switch

Pill radiogroup: Focus · **Gentle** (default) · Coach. Selected = white pill with a soft shadow.
`role="radiogroup"`, each option `role="radio"` with `aria-checked`. A one-line explainer below on first use.

## 11. Sync and offline badge

| State | Look | Copy |
|---|---|---|
| Synced | green dot on `--ink-ok-bg` | "Synced on 2 devices" / "Saved · works offline" |
| Saving | hollow dot on `--ink-sand` | "Saving…" |
| Offline | amber dot on `--ink-warn-bg` | "Offline · saved on this device" |
| AI unavailable | dash on sand | "Suggestions will retry" |

Never red: offline is safe by design.

## 12. Phone bottom sheet

22 px top radius, `--shadow-sheet`, grab handle 40×4. Holds one suggestion card at a time; dots show
position ("Suggestion 2 of 4"); swipe left/right moves between suggestions. Buttons are full-width, 48 px tall.

## 13. Context / genre picker

Pills: X · 280, LinkedIn, Instagram, Email, Article, Chapter, Short story, Script, Technical doc.
Selected = ink-filled pill. Email adds recipient and tone fields.

## 14. Library

Sidebar (genres with counts; "You": Writer profile, Progress, Settings), red **New draft** button, search,
"Inkwise is getting to know you · 6 of 12 traits learned" progress ring card, recent-draft cards
(genre tag, Fraunces title, Literata snippet, meta: words / chars / spoken time, date).
*Empty library:* a line drawing of a desk and "Your first draft starts here", with **New draft**.

## 15. Graduation moment

Dark card, red-pen mortarboard line icon, overline "Graduation moment", "You've graduated in Shorts scripts",
explanation that Inkwise now proofreads, **Share on LinkedIn**. Proofreading mode then shows an outline pill
"Graduated · proofreading only" in the header.

## 16. Buttons

- **Primary:** `--ink-accent` fill, white text, 10 px radius, 11×16 padding. One per screen region.
- **Secondary:** white fill, `--ink-line-strong` border.
- **Ink:** `--ink-text` fill (Review, chips when selected).
- **Ghost link:** underlined `--ink-text-soft` text (Not now, More help, Edit).

## Still to design (before spec 04, 27 Nov)

Writer profile trait card with evidence quotes, `/progress` charts, `/history`, settings, onboarding,
the Chrome extension popover inside a compose box, and full dark-theme screens. Use the same tokens and
card patterns above.
