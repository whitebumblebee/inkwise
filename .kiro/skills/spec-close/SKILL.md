---
name: spec-close
description: The close-the-spec checklist for an Inkwise spec - full evals 3 times, final gates, strict review and privacy audit, a spec summary with what is NOT done, steering lessons, and updates to docs/roadmap.md, docs/kiro-usage.md and docs/KIRO_LOG.md. Use when the last task of a spec is done or the product owner says to close a spec.
---

# /spec-close

Work through every item and paste evidence. Stop and ask if any item fails.

1. **All tasks done with evidence.** Every task in `.kiro/specs/<spec>/tasks.md` is `[x]`
   and its KIRO_LOG entry exists. List any that aren't.
2. **Gates.** Run `pnpm gate`; paste the full summary.
3. **Evals.** For every AI route the spec touched: `pnpm eval <name>` (3 runs, every model
   offered for the route). Paste the table against the brief's thresholds. Confirm the
   judge calibration for this spec (≥ 27/30) is recorded in `docs/evals/judges/`.
4. **Main journey.** The spec's last task (Playwright end-to-end) passes; paste output.
5. **Staging.** Deploy with `scripts/deploy-staging.sh`; paste the URLs and a smoke check.
6. **Reviews.** Run `/strict-review` on the spec's whole diff and `/privacy-audit`.
   Blockers must be fixed before closing.
7. **Summary** in `.kiro/specs/<spec>/summary.md`: what was built, the numbers (evals,
   cost per use, latency), decisions made with the product owner, **what is NOT done**
   (and where it moved), known risks.
8. **Steering lessons.** For each mistake that happened more than once or a pitfall found,
   propose a one-line addition to the matching steering file. Show the diff; apply after approval.
9. **Docs:**
   - `docs/roadmap.md`: mark the spec done with the date; update the next spec's notes.
   - `docs/kiro-usage.md`: add evidence rows (specs, PBT, hooks that fired and what they
     caught, steering, MCP, agents, powers, IDE) with file links.
   - `docs/KIRO_LOG.md`: a "Spec NN closed" entry.
   - `docs/data-model.md` is current (the hook regenerated it).
10. **Hand over.** Tell the product owner the spec is ready to try, with the staging URL,
    the demo account, and the files they should commit. Do not commit.
