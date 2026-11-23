---
inclusion: always
---

# Spec standards

When writing a spec from a brief in docs/briefs/:

Requirements
- EARS format. Every "Done when" line in the brief becomes at least one acceptance criterion.
- Always cover loading, empty and error states; per-user isolation; the brief's
  performance numbers; usage metering for AI work; the eval thresholds.
- Edge cases from the brief become acceptance criteria, not notes.

Design
- Data model changes (additive), the URL map and the API contracts.
- For AI routes: the prompt outline, what is cached, the structured output schema,
  the model, the eval dataset and the threshold.
- A failure-modes table: what fails, what the user sees, how it recovers.
- Correctness properties for property-based tests wherever there is logic: the help-level
  state machine, suggestion anchoring through edits, CRDT merges, profile merging,
  context rules, diffing changed paragraphs.
- Cost per use, and how it is measured.
- The libraries chosen, with why and the docs checked (via Context7).
- What is deliberately not done.

Tasks
- Thin vertical slices. The first task proves the riskiest unknown end to end.
- Each task is at most half a day, names the files it touches, and includes its own
  tests. There is never a "write tests" task at the end.
- Property-based test tasks are required, never marked optional.
- Every UI task names the screens in docs/design/screens/ it implements. Its evidence
  shows the built screen next to the design at 375 px and 1440 px, and lists any differences.
- After every 3–5 tasks, a CHECKPOINT task:
  - run all gates and paste the output
  - screenshots at 375 px and 1440 px
  - eval numbers for any AI route touched
  - a staging check for anything involving deploys, sync, jobs or the extension
  - a KIRO_LOG entry
  - then STOP and ask the product owner to try it.
- The last task is a Playwright test of the spec's main user journey, end to end.
- A task is never marked done without the definition-of-done evidence.
