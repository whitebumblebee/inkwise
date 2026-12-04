# Suggestion contract

The shapes the AI gateway, the review API and every client (web editor, extension, MCP
server) agree on. Source of truth: `packages/core/src/contracts/` (Zod 4). This document is
checked against the schemas by `packages/core/src/contracts/doc-sync.test.ts`: every
``| `field` |`` row under a `## Schema:` heading must match the schema's keys exactly, and
each JSON example must parse with its schema. Change both together.

All schemas are strict: an unknown field is rejected, and the candidate is dropped
(Requirement 11.8). Text is located by exact `quote` plus `occurrence`, never by offsets
from the model.

## Schema: ModelSuggestion

What the model returns for one suggestion. Lessons come from the rubric, not from the model.
`acceptModelSuggestions(target, activeRuleIds, candidates)` keeps a candidate only when it
parses, its `rule_id` is active (not retired), and `quote` occurs in the reviewed text at
least `occurrence` times.

| Field | Type | Limits | Meaning |
| --- | --- | --- | --- |
| `rule_id` | string | kebab-case; must be an active id in `rubric/rules.yaml` | The rubric rule this suggestion is about. |
| `quote` | string | 1–500 chars; must occur in the reviewed text | The exact text the suggestion points at. |
| `occurrence` | integer | ≥ 1; defaults to 1 | Which occurrence of `quote` is meant, counting from 1. |
| `severity` | enum | `low`, `medium`, `high` | How much the problem hurts the reader. |
| `what_is_wrong` | string | 1–240 chars | One sentence naming the problem, without rewriting the text. |
| `pointer` | string | 1–200 chars | Where to look to fix it (help level 1), never the fix itself. |
| `evidence` | string | optional; ≤ 300 chars | Why the model thinks the rule applies. |

```json
{
  "rule_id": "than-then",
  "quote": "more comments then",
  "occurrence": 1,
  "severity": "medium",
  "what_is_wrong": "This compares two things, so it needs “than”.",
  "pointer": "Look at the word after “more comments”."
}
```

## Schema: Suggestion

A suggestion as stored and sent to clients: every `ModelSuggestion` field plus the fields
the server adds.

| Field | Type | Limits | Meaning |
| --- | --- | --- | --- |
| `id` | string | UUID | The suggestion's id. |
| `document_id` | string | UUID | The document the suggestion belongs to (scoped to the signed-in user). |
| `revision_id` | string | UUID | The revision that was reviewed. |
| `rule_id` | string | kebab-case; active rubric id | As in `ModelSuggestion`. |
| `category` | enum | `idea`, `specificity`, `repetition`, `reader`, `readability`, `correctness` | The rule's category, copied from the rubric. |
| `severity` | enum | `low`, `medium`, `high` | As in `ModelSuggestion`. |
| `quote` | string | 1–500 chars | As in `ModelSuggestion`. Encrypted at rest; never logged. |
| `occurrence` | integer | ≥ 1; defaults to 1 | As in `ModelSuggestion`. |
| `quote_hash` | string | 64 lowercase hex chars | `quoteHash(dek, quote)`: HKDF-SHA256 then HMAC-SHA256 with the writer's data key, so quotes can be matched without storing them in clear. |
| `anchor_from` | string | non-empty; base64 | Encoded Yjs relative position of the start of the quote. |
| `anchor_to` | string | non-empty; base64 | Encoded Yjs relative position of the end of the quote. |
| `what_is_wrong` | string | 1–240 chars | As in `ModelSuggestion`. |
| `pointer` | string | 1–200 chars | As in `ModelSuggestion`. |
| `evidence` | string | optional; ≤ 300 chars | As in `ModelSuggestion`. |
| `help_level` | `1` \| `2` \| `3` \| `"mastered"` | one of the four | The help level for this rule and genre when the suggestion was made: pointer, hint, question, mastered. |
| `rewrite` | string | optional; ≤ 2000 chars | Inkwise's wording, shown only behind Show me and labelled "Written by Inkwise". |
| `prompt_version` | string | non-empty | The prompt version that produced it, e.g. `grammar@v1+abcd1234`. |
| `model` | string | non-empty | The model that produced it, e.g. `gemini-4-neon`. |

```json
{
  "id": "0b9f2c1e-6a4d-4e8b-9c3f-2d1a5e7b8c90",
  "document_id": "1c8e3d2f-7b5a-4f9c-8d4e-3e2b6f8c9da1",
  "revision_id": "2d7f4e3a-8c6b-4a0d-9e5f-4f3c7a9daeb2",
  "rule_id": "than-then",
  "category": "correctness",
  "severity": "medium",
  "quote": "more comments then",
  "occurrence": 1,
  "quote_hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "anchor_from": "AQID",
  "anchor_to": "BAUG",
  "what_is_wrong": "This compares two things, so it needs “than”.",
  "pointer": "Look at the word after “more comments”.",
  "help_level": 1,
  "prompt_version": "grammar@v1+abcd1234",
  "model": "gemini-4-neon"
}
```

## Schema: ReviewResponse

The outcome of one review request (Requirement 11.2). Anything but `ok` is shown to the
writer with the status copy below, never as an error page.

| Field | Type | Limits | Meaning |
| --- | --- | --- | --- |
| `status` | enum | `ok`, `will_retry`, `blocked`, `over_budget` | Whether the review ran. |
| `suggestions` | array of `Suggestion` | ≤ 50 items; may be empty | The suggestions for the reviewed text. |
| `retry_after_ms` | integer | optional; > 0 | With `will_retry`: when the client should try again. |

```json
{
  "status": "will_retry",
  "suggestions": [],
  "retry_after_ms": 30000
}
```

## Status copy

What the writer sees for each status other than `ok` (`REVIEW_STATUS_COPY`).

| Status | Copy |
| --- | --- |
| `will_retry` | Suggestions will retry |
| `blocked` | Inkwise can't review this passage |
| `over_budget` | Suggestions are paused until tomorrow |
