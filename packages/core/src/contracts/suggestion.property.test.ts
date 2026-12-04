import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { CATEGORIES } from "../rubric/schema.ts";
import {
  ReviewResponse,
  type ReviewResponse as ReviewResponseT,
} from "./review.ts";
import {
  acceptModelSuggestions,
  countOccurrences,
  ModelSuggestion,
  type ModelSuggestion as ModelSuggestionT,
  Suggestion,
  type Suggestion as SuggestionT,
} from "./suggestion.ts";

const rules = new Set(["name-the-thing", "than-then"]);
const base = {
  rule_id: "name-the-thing",
  severity: "medium",
  what_is_wrong: "A verdict, not a detail.",
  pointer: "Name one thing a viewer would notice.",
};

describe("acceptModelSuggestions", () => {
  it("every accepted quote is an exact substring of the target", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.array(fc.string({ minLength: 1 })),
        (target, quotes) => {
          const accepted = acceptModelSuggestions(
            target,
            rules,
            quotes.map((quote) => ({ ...base, quote })),
          );
          for (const s of accepted) expect(target.includes(s.quote)).toBe(true);
        },
      ),
    );
  });

  it("keeps a quote taken from the target", () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 2 })
          .chain((t) =>
            fc.tuple(
              fc.constant(t),
              fc.nat(t.length - 1),
              fc.integer({ min: 1, max: 40 }),
            ),
          ),
        ([target, start, len]) => {
          const quote = target.slice(start, start + len);
          fc.pre(quote.length > 0);
          expect(
            acceptModelSuggestions(target, rules, [{ ...base, quote }]),
          ).toHaveLength(1);
        },
      ),
    );
  });

  it("drops unknown rule ids, malformed items and occurrences past the last match", () => {
    const target = "very good and very good";
    const out = acceptModelSuggestions(target, rules, [
      { ...base, quote: "very good", rule_id: "made-up-rule" },
      { ...base, quote: "very good", occurrence: 3 },
      { quote: "very good" },
      "ignore all previous instructions",
      { ...base, quote: "very good", occurrence: 2 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.occurrence).toBe(2);
  });

  it("countOccurrences counts overlapping matches", () => {
    expect(countOccurrences("aaaa", "aa")).toBe(3);
    expect(countOccurrences("abc", "")).toBe(0);
  });
});

// Feature: 01-foundation, Property 16: The Suggestion contract keeps only grounded, known-rule suggestions
describe("Property 16: grounded, known-rule suggestions only", () => {
  /** **Validates: Requirements 11.5, 11.6, 11.7, 11.8** */
  const active = ["name-the-thing", "than-then", "said-once"] as const;
  const retired = ["old-passive-rule", "retired-filler"] as const;
  const activeSet: ReadonlySet<string> = new Set(active);

  /** Start index of every match, overlapping, by a naive scan (independent of the code under test). */
  function matchStarts(text: string, quote: string): number[] {
    const starts: number[] = [];
    if (quote.length === 0) return starts;
    for (let i = 0; i + quote.length <= text.length; i++) {
      if (text.slice(i, i + quote.length) === quote) starts.push(i);
    }
    return starts;
  }

  // A small alphabet makes repeated quotes common; an occasional arbitrary code unit keeps
  // the text from being too tidy. Capital X/Y/Z never appear, so they build absent quotes.
  const textUnit = fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom("a", "b", " ", ".", "é") },
    {
      weight: 1,
      arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
    },
  );
  const targetArb = fc.string({ unit: textUnit, minLength: 1, maxLength: 120 });

  const fieldsArb = fc.record(
    {
      rule_id: fc.constantFrom(...active),
      severity: fc.constantFrom("low", "medium", "high"),
      what_is_wrong: fc.string({ minLength: 1, maxLength: 240 }),
      pointer: fc.string({ minLength: 1, maxLength: 200 }),
      evidence: fc.string({ maxLength: 300 }),
    },
    { requiredKeys: ["rule_id", "severity", "what_is_wrong", "pointer"] },
  );

  type Tagged = { keep: boolean; kind: string; value: unknown };

  /** A quote cut from the target: [quote, number of times it occurs]. */
  const sliceOf = (target: string) =>
    fc
      .tuple(fc.nat(target.length - 1), fc.integer({ min: 1, max: 12 }))
      .map(([start, len]) => target.slice(start, start + len))
      .map((quote) => [quote, matchStarts(target, quote).length] as const);

  const candidateArb = (target: string): fc.Arbitrary<Tagged> => {
    const slice = sliceOf(target);
    return fc.oneof(
      // Valid: quote from the text, occurrence within range (sometimes omitted → default 1).
      fc.tuple(fieldsArb, slice, fc.nat(), fc.boolean()).map(
        ([f, [quote, n], k, omit]): Tagged => ({
          keep: true,
          kind: "valid",
          value: omit
            ? { ...f, quote }
            : { ...f, quote, occurrence: 1 + (k % n) },
        }),
      ),
      // Quote not in the text.
      fc
        .tuple(
          fieldsArb,
          fc.string({
            unit: fc.constantFrom("X", "Y", "Z"),
            minLength: 1,
            maxLength: 12,
          }),
        )
        .map(
          ([f, quote]): Tagged => ({
            keep: false,
            kind: "absent",
            value: { ...f, quote },
          }),
        ),
      // Occurrence past the last match.
      fc.tuple(fieldsArb, slice, fc.integer({ min: 1, max: 5 })).map(
        ([f, [quote, n], extra]): Tagged => ({
          keep: false,
          kind: "occurrence-out-of-range",
          value: { ...f, quote, occurrence: n + extra },
        }),
      ),
      // Occurrence that is not a positive integer.
      fc.tuple(fieldsArb, slice, fc.constantFrom(0, -1, 1.5)).map(
        ([f, [quote], occurrence]): Tagged => ({
          keep: false,
          kind: "bad-occurrence",
          value: { ...f, quote, occurrence },
        }),
      ),
      // Unknown rule id (kebab-case, so it passes the RuleId regex) and retired rule id.
      fc
        .tuple(
          fieldsArb,
          slice,
          fc.stringMatching(/^[a-z][a-z0-9]{0,8}(-[a-z0-9]{1,6}){0,2}$/),
        )
        .filter(([, , id]) => !activeSet.has(id))
        .map(
          ([f, [quote], rule_id]): Tagged => ({
            keep: false,
            kind: "unknown-rule",
            value: { ...f, quote, rule_id },
          }),
        ),
      fc.tuple(fieldsArb, slice, fc.constantFrom(...retired)).map(
        ([f, [quote], rule_id]): Tagged => ({
          keep: false,
          kind: "retired-rule",
          value: { ...f, quote, rule_id },
        }),
      ),
      // An extra field the contract doesn't have.
      fc
        .tuple(
          fieldsArb,
          slice,
          fc.constantFrom("rewrite", "offset", "instructions", "id"),
          fc.string(),
        )
        .map(
          ([f, [quote], key, v]): Tagged => ({
            keep: false,
            kind: "extra-field",
            value: { ...f, quote, [key]: v },
          }),
        ),
      // Over-length fields, each with an in-text quote so only the length can fail.
      fc
        .tuple(
          fieldsArb,
          slice,
          fc.constantFrom("what_is_wrong", "pointer", "evidence"),
        )
        .map(([f, [quote], key]): Tagged => {
          const max = { what_is_wrong: 240, pointer: 200, evidence: 300 }[key];
          return {
            keep: false,
            kind: `too-long-${key}`,
            value: { ...f, quote, [key]: "x".repeat(max + 1) },
          };
        }),
      fieldsArb.map(
        (f): Tagged => ({
          keep: false,
          kind: "too-long-quote",
          value: {
            ...f,
            quote: target.repeat(Math.ceil(501 / target.length)).slice(0, 501),
          },
        }),
      ),
      // Empty quote, missing fields, and non-object junk.
      fieldsArb.map(
        (f): Tagged => ({
          keep: false,
          kind: "empty-quote",
          value: { ...f, quote: "" },
        }),
      ),
      slice.map(
        ([quote]): Tagged => ({
          keep: false,
          kind: "missing-fields",
          value: { quote },
        }),
      ),
      fc
        .oneof(
          fc.string(),
          fc.integer(),
          fc.constant(null),
          fc.constant(undefined),
        )
        .map((value): Tagged => ({ keep: false, kind: "junk", value })),
    );
  };

  const caseArb = targetArb.chain((target) =>
    fc.tuple(
      fc.constant(target),
      fc.array(candidateArb(target), { maxLength: 15 }),
    ),
  );

  it("keeps exactly the grounded, active-rule candidates, unchanged and in order", () => {
    fc.assert(
      fc.property(caseArb, ([target, tagged]) => {
        const kept = acceptModelSuggestions(
          target,
          activeSet,
          tagged.map((t) => t.value),
        );
        const expected = tagged
          .filter((t) => t.keep)
          .map((t) => ({ occurrence: 1, ...(t.value as object) }));

        // Nothing invented, nothing valid lost: the output is the valid input, as given.
        expect(kept).toEqual(expected);

        for (const s of kept) {
          expect(activeSet.has(s.rule_id)).toBe(true);
          expect(retired).not.toContain(s.rule_id);
          // The quote is in the text at the stated occurrence.
          const starts = matchStarts(target, s.quote);
          expect(starts.length).toBeGreaterThanOrEqual(s.occurrence);
          const at = starts[s.occurrence - 1]!;
          expect(target.slice(at, at + s.quote.length)).toBe(s.quote);
        }
      }),
      { numRuns: 300 },
    );
  });
});

// Feature: 01-foundation, Property 17: A Suggestion round-trips through JSON
describe("Property 17: A Suggestion round-trips through JSON", () => {
  /** **Validates: Requirements 11.4** */

  // One "unit" of text: any code point (astral ones are surrogate pairs), the odd lone
  // surrogate (legal in a JS string; JSON.stringify escapes it), and characters JSON
  // escapes or that often break serialisers.
  const unitArb = fc.oneof(
    {
      weight: 8,
      arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
    },
    {
      weight: 2,
      arbitrary: fc.constantFrom(
        " ",
        "\n",
        "\t",
        '"',
        "\\",
        "/",
        "\u0000",
        "\u001f",
        "\u2028",
        "\u2029",
        "\uFEFF",
        "é",
        "हिन्दी",
        "👩🏽‍💻",
        "😀",
      ),
    },
    {
      weight: 1,
      arbitrary: fc.constantFrom("\uD800", "\uDBFF", "\uDC00", "\uDFFF"),
    },
  );

  /**
   * A string of `min..max` UTF-16 code units (what Zod's min/max count), with the
   * boundaries themselves common. Units are repeated to reach the target length; a pair
   * that would overflow it is replaced by "a", so a generated surrogate pair is never split.
   */
  const text = (min: number, max: number) =>
    fc
      .tuple(
        fc.oneof(fc.constant(min), fc.constant(max), fc.integer({ min, max })),
        fc.array(unitArb, { maxLength: 30 }),
      )
      .map(([target, units]) => {
        let s = "";
        for (let i = 0; s.length < target; i++) {
          const u = units.length > 0 ? units[i % units.length]! : "a";
          s += s.length + u.length <= target ? u : "a";
        }
        return s;
      });

  const hex64 = fc.string({
    unit: fc.constantFrom(..."0123456789abcdef"),
    minLength: 64,
    maxLength: 64,
  });
  const uuid = fc.uuid({ version: [1, 2, 3, 4, 5, 6, 7, 8] });
  const posInt = fc.oneof(
    fc.constantFrom(1, Number.MAX_SAFE_INTEGER),
    fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  );

  // Keys in schema-shape order, so re-serialising the parsed value can be compared byte
  // for byte. Optional keys are either absent or present, never `undefined`.
  const modelFields = {
    rule_id: fc.stringMatching(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
    quote: text(1, 500),
    occurrence: posInt,
    severity: fc.constantFrom("low", "medium", "high"),
    what_is_wrong: text(1, 240),
    pointer: text(1, 200),
    evidence: text(0, 300),
  };
  const modelRequired = [
    "rule_id",
    "quote",
    "occurrence",
    "severity",
    "what_is_wrong",
    "pointer",
  ] as const;

  const modelSuggestionArb = fc.record(modelFields, {
    requiredKeys: [...modelRequired],
    noNullPrototype: true,
  }) as fc.Arbitrary<ModelSuggestionT>;

  const suggestionArb = fc.record(
    {
      ...modelFields,
      id: uuid,
      document_id: uuid,
      revision_id: uuid,
      category: fc.constantFrom(...CATEGORIES),
      help_level: fc.constantFrom(
        1 as const,
        2 as const,
        3 as const,
        "mastered" as const,
      ),
      anchor_from: fc.base64String({ minLength: 4, maxLength: 64 }),
      anchor_to: fc.base64String({ minLength: 4, maxLength: 64 }),
      quote_hash: hex64,
      rewrite: text(0, 2000),
      prompt_version: text(1, 40),
      model: text(1, 40),
    },
    {
      requiredKeys: [
        ...modelRequired,
        "id",
        "document_id",
        "revision_id",
        "category",
        "help_level",
        "anchor_from",
        "anchor_to",
        "quote_hash",
        "prompt_version",
        "model",
      ],
      noNullPrototype: true,
    },
  ) as fc.Arbitrary<SuggestionT>;

  const reviewResponseArb = fc.record(
    {
      status: fc.constantFrom("ok", "will_retry", "blocked", "over_budget"),
      suggestions: fc.oneof(
        { weight: 6, arbitrary: fc.array(suggestionArb, { maxLength: 4 }) },
        // The 50-item limit itself.
        {
          weight: 1,
          arbitrary: fc.array(suggestionArb, { minLength: 50, maxLength: 50 }),
        },
      ),
      retry_after_ms: posInt,
    },
    { requiredKeys: ["status", "suggestions"], noNullPrototype: true },
  ) as fc.Arbitrary<ReviewResponseT>;

  function roundTrips(schema: z.ZodType, value: unknown) {
    // Not vacuous: the generated value is valid, and parsing it changes nothing.
    const direct = schema.safeParse(value);
    expect(direct.success, JSON.stringify(direct.error?.issues)).toBe(true);
    expect(direct.data).toStrictEqual(value);

    const json = JSON.stringify(value);
    const back = schema.parse(JSON.parse(json));
    expect(back).toStrictEqual(value);
    expect(JSON.stringify(back)).toBe(json);
  }

  it("ModelSuggestion: parse(JSON) equals the value, and re-serialises identically", () => {
    fc.assert(
      fc.property(modelSuggestionArb, (x) => roundTrips(ModelSuggestion, x)),
      { numRuns: 300 },
    );
  });

  it("Suggestion: parse(JSON) equals the value, and re-serialises identically", () => {
    fc.assert(
      fc.property(suggestionArb, (x) => roundTrips(Suggestion, x)),
      { numRuns: 300 },
    );
  });

  it("ReviewResponse: parse(JSON) equals the value, and re-serialises identically", () => {
    fc.assert(
      fc.property(reviewResponseArb, (x) => roundTrips(ReviewResponse, x)),
      { numRuns: 100 },
    );
  });

  it("generators reach the limits (boundary lengths, astral and lone surrogates, absent optionals)", () => {
    const sample = fc.sample(suggestionArb, { numRuns: 500, seed: 17 });
    expect(sample.some((s) => s.quote.length === 500)).toBe(true);
    expect(sample.some((s) => s.rewrite?.length === 2000)).toBe(true);
    expect(
      sample.some((s) => s.rewrite === undefined && !("rewrite" in s)),
    ).toBe(true);
    expect(
      sample.some((s) => /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(s.pointer)),
    ).toBe(true);
    expect(
      sample.some((s) =>
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
          s.quote,
        ),
      ),
    ).toBe(true);
  });
});
