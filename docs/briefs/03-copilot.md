# Brief 03: The copilot (guidance, Show me, Ask Inkwise, Write it for me)

## Who and why
The core loop. The writer drafts, and Inkwise guides them to fix what makes it slop,
wrong or hard to read, by themselves where possible. Inkwise writes only when asked.

## User stories
- I pick a genre (video or shorts script, blog, X / Instagram / LinkedIn post, novel
  chapter, short story, technical or scientific doc, email with recipient and tone). The
  review uses that genre's pack.
- I set my intent in one sentence, or Inkwise proposes one from my draft for me to confirm.
- Suggestions appear **at the right moment**, never while I'm typing a sentence:
  - **Grammar and spelling:** after a sentence ends (end punctuation plus a ~1.5 s pause).
  - **Word choice, slop, clarity:** when I leave a paragraph, or pause in it for 4+ s.
  - **Ideas, structure, reader replay:** only when I press Review (⌘↵).
- I choose a mode:
  - **Focus:** nothing until I ask.
  - **Gentle** (the default): the rhythm above.
  - **Coach:** everything, sooner.
- Each suggestion shows:
  - what's wrong
  - the rule, with a short lesson, using my own sentence as the example
  - a pointer on how to fix it myself

  **Show me** reveals how Inkwise would write it, in my voice. I accept, edit or reject;
  rejecting asks "why?" with one tap (it's my style / it's wrong / not now).
- **Ask Inkwise:** a chat beside my draft. It answers questions about my draft, helps me
  start by asking questions and outlining from *my* notes, and explains any rule.
- **Write it for me:** I can ask for a full draft from a topic or my notes. Inkwise first
  offers "Want to try it yourself with my help?" If I still want the draft, it writes in my
  voice, marks the text as Inkwise-written, and keeps it out of my progress.
- **Reader replay:** what a reader takes away, what confused them, where they'd stop
  reading, and how well that matches my intent.

## Done when
- **Genre packs as data** (rubric/genres/*.yaml), each with tests. A pack lists:
  - which rules apply, and how strictly
  - what's allowed (fragments in scripts and fiction dialogue; repetition for emphasis in scripts)
  - genre-specific rules (a hook for shorts and posts; point-of-view consistency in fiction;
    precision and defined terms in technical writing)
  - length limits
- One review route applies the rubric (01), the genre pack, the writer profile (04) and
  the help level per rule (05). It returns Suggestions in the contract shape, using stubs
  for 04 and 05 until they land.
- The timing rules are implemented in the editor and tested (fake timers): no suggestion
  ever appears for the sentence the cursor is in.
- Suggestions and Show me never add claims, facts or opinions that aren't in the draft.
  Write it for me output is always labelled in the document's revision history.
- Only changed sentences or paragraphs are re-reviewed; results stream in.
- Evals in docs/evals/ (datasets labelled by the creator, **per genre**):
  - slop detection precision ≥ 85% (we'd rather miss than nag), recall reported
  - grammar: ≥ 90% of real mistakes in 60 labelled sentences caught, false alarms reported
  - pointer quality: the writer can fix it from the pointer alone, judged ≥ 85%
  - no invented content in suggestions and Show me: 100%
  - lesson and explanation quality (LLM judge, spot-checked by the creator) ≥ 90%
  - genre fit: no false alarms on things the genre allows ≥ 90%
  - reader replay faithful to the text ≥ 90%
  - Write it for me: voice fidelity, scored with the 04 eval

## Non-functional
- Grammar suggestions within 1.5 s of a sentence ending. Paragraph suggestions within 3 s.
  Reader replay under 8 s, streamed.
- Cost per 1,000 words reviewed is measured and shown in the admin view.

## Out of scope
Song lyrics; plagiarism checks.
