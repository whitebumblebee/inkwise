---
inclusion: fileMatch
fileMatchPattern: ["apps/web/src/**", "apps/extension/**"]
---

# UI: rules and pitfalls

The design is the source of truth. Principles, copy tone, do's and don'ts: #[[file:docs/design/README.md]]

Every component's anatomy, states, behaviour and accessibility: #[[file:docs/design/components.md]]

The tokens (the only allowed colours, sizes, fonts, radii, shadows and motion): #[[file:docs/design/tokens.css]]

Screens and routes: `docs/design/handoff.md`. Screenshots to match:
`docs/design/screens/*.png` (2× scale). `docs/design/prototype/*.html` is for measuring only;
never copy code from it.

## Tokens → Tailwind (apps/web/src/styles/globals.css)

`globals.css` imports a verbatim copy of `docs/design/tokens.css` (`tokens.css` next to it;
the test `tokens-sync.test.ts` fails if the copy drifts) and maps it into Tailwind 4 with
`@theme inline`, after clearing every default namespace with `--*: initial`. Tailwind
therefore has **no** default colours, font sizes, radii or shadows: a class that isn't a
token doesn't exist. The block is `@theme inline reference`: without `reference`, Tailwind
re-declares names it shares with tokens.css (`--radius-page: var(--radius-page)`), which is
circular and silently breaks the token. Default line heights are gone too; use
`leading-display`, `leading-reading`, `leading-ui`.

| Tailwind namespace | Example class                                                                                                           | Token                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `--color-*`        | `bg-paper`, `text-ink`, `text-body`, `border-line`, `bg-accent`, `text-cat-specificity`, `bg-cat-idea-bg`, `ring-focus` | `--ink-*`, `--cat-*`    |
| `--font-*`         | `font-display`, `font-reading`, `font-ui`, `font-mono`                                                                  | `--font-*`              |
| `--text-*`         | `text-display-xl`, `text-title`, `text-editor`, `text-ui`, `text-ui-s`                                                  | `--text-*`              |
| `--spacing`        | `p-4` = 16 px, `gap-6` = 24 px (4 px base)                                                                              | `--space-*`             |
| `--radius-*`       | `rounded-page`, `rounded-control`, `rounded-card`, `rounded-sheet`, `rounded-pill`                                      | `--radius-*`            |
| `--shadow-*`       | `shadow-card`, `shadow-sheet`, `shadow-page`                                                                            | `--shadow-*`            |
| `--breakpoint-*`   | `sm` 640, `md` 960, `lg` 1280                                                                                           | handoff.md layout rules |

## Rules

- **Never hard-code a colour, size or font** outside the tokens: no hex, `rgb()`, `px` font
  sizes, arbitrary values (`text-[17px]`, `bg-[#fff]`) or inline styles with literals.
  The lint rule `inkwise/no-hardcoded-style` fails the build on them. Layout maths that
  is not a visual token (`max-w-[68ch]`, `flex: 999 1 560px` from handoff.md) is allowed
  and must cite handoff.md in a comment.
- Suggestion underlines use the `.sg .sg-<category>` classes from tokens.css; colour never
  works alone.
- One red (`accent`) action per screen region. Correctness is magenta-rose, never red.
  Offline is amber, never red.
- Fonts are self-hosted with `next/font` (Fraunces, Literata, DM Sans, JetBrains Mono)
  and exposed as the `--font-*` variables.
- Light and dark: dark applies with `[data-theme="dark"]` or the OS preference.
- Touch targets ≥ 44 px (`--hit-min`). Real `<button>`, `<a>`, `<input>` + `<label>`.
  Focus is a 3 px `focus` outline, 2 px offset, on every interactive element.
- Respect reduced motion; never animate while the user is typing or in the sentence holding the cursor.
- Every data-fetching view has loading, empty and error states with the copy from
  components.md (never "something went wrong").
- Every screen has its own URL; reload and back keep the place (state in the URL, not memory).
- 375 px and 1440 px with no sideways scroll; Playwright checks `scrollWidth <= innerWidth`.
- Copy: second person, short, no exclamation marks, no emoji, no "AI-powered". Buttons are
  first person from the writer ("I'll fix it", "Show me", "Not now").
- Screens not designed yet (profile, /progress, /history, settings, onboarding, extension
  popover, dark screens) are composed from existing tokens and card patterns, and flagged
  at the checkpoint. Never invent a new colour or card style.

## Evidence for UI tasks

Screenshot the built screen at 375 px and 1440 px next to the design PNG and list the
differences (spacing within a few px, copy matches unless the brief changed it).
