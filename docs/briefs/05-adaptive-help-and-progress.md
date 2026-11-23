# Brief 05: Adaptive help, graduation and progress (learning to write as a human)

## Who and why
Good coaching steps back as you grow. Help fades per rule as the writer masters it,
progress is visible, and a writer can **graduate** in a genre — shifting Inkwise from active
coach into a quiet proofreader and on-demand editor.

## User stories
- At first I get a pointer, a lesson, and Show me available. As I improve at a rule, I get
  only a hint. Later, only a question. When I've mastered it, Inkwise tells me and stops flagging it.
- This includes the thinking rules ("no real idea", "written for me, not the reader"):
  from "here's the idea hiding in your draft", to a hint, to "what's your one claim?".
- I can always ask for more help on any suggestion.
- I **graduate** in a genre when every core rule for it is mastered. I get a moment worth
  sharing (a certificate page and a LinkedIn-ready badge), and Inkwise switches to
  **proofreading mode** for that genre: correctness only, plus a full review on request.
- If an old habit comes back after graduating, help for that rule returns quietly.
- I see my progress at /progress:
  - help levels per rule and per genre
  - slop per 100 words per week
  - a monthly reader-replay score on new drafts
  - before-and-after sentences from my own writing
- Optional: a 2-minute practice on my weakest rule, using my own old sentences.
- Optional: a weekly summary of what improved and one thing to work on next.

## Done when
- A skill state per user, per rule, per genre: help level 1–3 plus mastered. There are
  documented rules for moving between levels, for example "move up after 5 times you
  fixed it yourself across 3 days with no repeat; move down after 3 repeats in a week".
  - Fixing it yourself counts fully. Accepting after Show me counts much less. Write it
    for me text never counts.
- Graduation per genre and proofreading mode; relapse brings help back for that rule only.
- Unit and property-based tests cover the state machine:
  - it never skips a level
  - mastery and graduation need evidence
  - moving down is possible
  - revealed or AI-written text can never cause mastery
- "Fixed it yourself" is detected when the writer changes flagged text so the rule
  passes, without revealing or accepting the rewrite.
- The review (03) reads the help level per rule and shapes each suggestion to match.
- The demo account has 6 weeks of seeded history, clearly labelled as seeded, ending in one
  graduated genre.
- Eval: on 20 synthetic histories, the chosen help levels, graduation and "next thing to
  work on" are judged right ≥ 90%.

## Out of scope
Points, streaks and leaderboards.
