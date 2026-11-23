---
inclusion: auto
name: evals
description: How Inkwise writes eval datasets, LLM judges and thresholds, runs the eval harness (pnpm eval), uses the eval cache, calibrates the Gemini 4 Hydrogen judge, and reads eval results. Use when creating or changing an eval, a dataset, a judge, a prompt, a model choice, or when interpreting docs/evals results.
---

# Evals

## Layout
```
evals/
  src/                  harness: runner, cache, judges, report writer
  <name>/
    eval.config.ts      route, model(s), judge, thresholds, smoke subset
    dataset.jsonl       one item per line: { id, input, labels, tags }
    judge.md            judge prompt (versioned like prompts: judge.v<N>.md)
    calibration.jsonl   30 creator-labelled items held out from judge development
docs/evals/<name>/<date>.md   results (committed by the product owner)
evals/.cache/           result cache (gitignored)
```

## Running
- `pnpm eval <name>`: full run, 3 runs per item, writes `docs/evals/<name>/<YYYY-MM-DD>.md`.
- `pnpm eval <name> --smoke`: 10 items, 1 run (per task when an AI route or prompt changes).
- `pnpm eval <name> --runs 1`: one full run (at each CHECKPOINT).
- `pnpm eval <name> --calibrate`: runs the judge on `calibration.jsonl` and reports agreement.
- Evals run in `env=eval` with their own daily cap. Product routes are evaluated on the
  product model, and on every model offered for that route (the user-selectable grammar
  model means each offered model has its own result file section).

## Datasets
- Labels come from the creator (the product owner). Never generate labels with the model
  being evaluated. Synthetic inputs are fine if tagged `synthetic`.
- Each item: `id` (stable, never reused), `input` (the exact route input), `labels` (what a
  correct answer must or must not contain), `tags` (genre, rule ids, `injection`, `hard`).
- Every route's dataset includes injection items: instructions hidden in the draft, in a
  quoted email, in a pasted sample and in stored evidence (`tags: ["injection"]`).
- Per genre where the brief says per genre. Balance passes and fails for precision metrics.
- Never edit an item in place after a result references it; add a new id and retire the old.

## Judges
- Deterministic checks first (substring, schema, rule id exists, numbers and names not in
  the source). An LLM judge only where meaning must be judged.
- The judge is Gemini 4 Hydrogen: Batch API for full runs, standard API for smoke runs.
- A judge counts only after it agrees with the creator's labels on ≥ 90% (27 of 30) of its
  calibration set, once per spec and again whenever `judge.v<N>.md` changes. Report Cohen's
  kappa and the confusion matrix. Never tune the judge prompt on the calibration items.
- Hide model names from the judge. Pairwise judges run both orders; a win counts only if it
  holds in both.
- "No invented content" (100% gate) = deterministic novelty check AND judge; any flag fails
  the item; the creator reviews every flagged item.

## Thresholds
From the brief, in `eval.config.ts`. 100% gates (no invented content, injection) must pass
on **every** run. Other thresholds apply to the **mean** of 3 runs; report min, max and spread.

## The cache
Key: `sha256(route, prompt_version, model, generation config, rubric hash, item input hash,
run index)`. Judge results: `sha256(judge version, judge model, candidate output hash)`.
Unchanged items come from the cache, so re-running after a one-item change costs one item.
Never delete the cache to "get a fresh run"; change the run index (`--runs`) instead.

## Reading results
Each result file shows: pass rate per metric vs threshold (PASS/FAIL), per genre and per
tag, cost (product + judge, with cache hits), p50/p95 latency, the prompt version, model,
judge calibration date, and the failed item ids with the judge's reason. When a number
moves, compare per-tag rows before concluding: a drop in one genre hidden by a rise in
another is a failure. Paste the before and after table for every prompt change.
