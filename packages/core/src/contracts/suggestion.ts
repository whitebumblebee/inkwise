import { z } from "zod";
import { Category, RuleId } from "../rubric/schema.ts";

/**
 * The Suggestion contract (draft). Spec 01 finalises it in docs/contracts/suggestion.md;
 * specs 03-06 build against it. Locating text is by exact quote, never by offsets from
 * the model (see editor-sync steering).
 */
export const HelpLevel = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal("mastered"),
]);
export type HelpLevel = z.infer<typeof HelpLevel>;

export const Severity = z.enum(["low", "medium", "high"]);

/** What the model returns for one suggestion. Lessons come from the rubric, not from here. */
export const ModelSuggestion = z
  .object({
    rule_id: RuleId,
    quote: z.string().min(1).max(500),
    occurrence: z.number().int().min(1).default(1),
    severity: Severity,
    what_is_wrong: z.string().min(1).max(240),
    pointer: z.string().min(1).max(200),
    evidence: z.string().max(300).optional(),
  })
  .strict();
export type ModelSuggestion = z.infer<typeof ModelSuggestion>;

/** A suggestion as stored and sent to clients. */
export const Suggestion = ModelSuggestion.extend({
  id: z.uuid(),
  document_id: z.uuid(),
  revision_id: z.uuid(),
  category: Category,
  help_level: HelpLevel,
  /** Base64 of encoded Yjs relative positions. */
  anchor_from: z.string().min(1),
  anchor_to: z.string().min(1),
  quote_hash: z.string().regex(/^[0-9a-f]{64}$/),
  rewrite: z.string().max(2000).optional(),
  prompt_version: z.string().min(1),
  model: z.string().min(1),
}).strict();
export type Suggestion = z.infer<typeof Suggestion>;

/**
 * Keeps only suggestions whose quote occurs in the reviewed text at least `occurrence`
 * times (11.5) and whose rule is active (11.6). Pass `activeRuleIds(rubric)` from
 * `@inkwise/core/rubric` (or a subset of it), never every id: retired ids must be dropped.
 * An unknown field fails the strict schema and drops the candidate (11.8). This is the
 * first injection defence: the model can't point at text that isn't there, or at a rule
 * we don't have.
 */
export function acceptModelSuggestions(
  target: string,
  activeRuleIds: ReadonlySet<string>,
  candidates: readonly unknown[],
): ModelSuggestion[] {
  const out: ModelSuggestion[] = [];
  for (const candidate of candidates) {
    const parsed = ModelSuggestion.safeParse(candidate);
    if (!parsed.success) continue;
    const s = parsed.data;
    if (!activeRuleIds.has(s.rule_id)) continue;
    if (countOccurrences(target, s.quote) < s.occurrence) continue;
    out.push(s);
  }
  return out;
}

export function countOccurrences(text: string, quote: string): number {
  if (quote.length === 0) return 0;
  let count = 0;
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1))
    count++;
  return count;
}
