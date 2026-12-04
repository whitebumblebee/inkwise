// Feature: 01-foundation, Property 20: Cost is non-negative and monotonic in token counts
// **Validates: Requirements 14.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { costMicros, type TokenUsage } from "./cost.ts";
import { MODELS, type ModelInfo } from "./models.ts";

const RUNS = { numRuns: 200 };

/**
 * Upper bound per token count: 10^12 tokens, about a million times any real context
 * window. At the highest registry price (15 USD per million) four such counts cost
 * 6 × 10^13 micros, inside Number.MAX_SAFE_INTEGER, which `usage_event.cost_micros`
 * (bigint, mode "number") needs.
 */
const MAX_TOKENS = 1_000_000_000_000;

const models = Object.values(MODELS as Record<string, ModelInfo>);
const modelArb = fc.constantFrom(...models);
const count = fc.nat({ max: MAX_TOKENS });
const batchArb = fc.boolean();

/** Usage as Gemini reports it: cached tokens are part of the prompt, so cached ≤ input. */
const usageArb: fc.Arbitrary<TokenUsage> = fc
  .record({ input: count, cachedShare: fc.double({ min: 0, max: 1, noNaN: true }), output: count, thinking: count })
  .map(({ input, cachedShare, output, thinking }) => ({
    input,
    cached: Math.floor(input * cachedShare),
    output,
    thinking,
  }));

/** Exact decimal price as a fraction n / 10^k, so the reference formula has no float error. */
function fraction(price: number): { n: bigint; d: bigint } {
  const [whole, frac = ""] = price.toString().split(".");
  expect(price.toString()).not.toMatch(/e/i);
  return { n: BigInt(whole + frac), d: 10n ** BigInt(frac.length) };
}

/**
 * The design's formula, in exact rational arithmetic:
 * micros = ceil(((input − cached) × input + cached × cachedInput + (output + thinking) × output)
 *               × (batch ? batchDiscount : 1)),
 * prices in USD per million tokens (so tokens × price = micro-dollars).
 */
function exactCostMicros(model: ModelInfo, u: TokenUsage, batch: boolean): bigint {
  const pIn = fraction(model.price.input);
  const pCached = fraction(model.price.cachedInput);
  const pOut = fraction(model.price.output);
  const disc = batch ? fraction(model.price.batchDiscount) : { n: 1n, d: 1n };
  const d = pIn.d * pCached.d * pOut.d;
  const uncached = BigInt(Math.max(0, u.input - u.cached));
  const num =
    uncached * pIn.n * (d / pIn.d) +
    BigInt(u.cached) * pCached.n * (d / pCached.d) +
    BigInt(u.output + u.thinking) * pOut.n * (d / pOut.d);
  const n = num * disc.n;
  const den = d * disc.d;
  return (n + den - 1n) / den;
}

describe("Property 20: cost is non-negative and monotonic in token counts", () => {
  it("is a non-negative safe integer number of micro-dollars", () => {
    fc.assert(
      fc.property(modelArb, usageArb, batchArb, (model, usage, batch) => {
        const cost = costMicros(model, usage, { batch });
        expect(Number.isSafeInteger(cost)).toBe(true);
        expect(cost).toBeGreaterThanOrEqual(0);
      }),
      RUNS,
    );
  });

  it("is zero for zero tokens", () => {
    for (const model of models) {
      for (const batch of [false, true]) {
        expect(costMicros(model, { input: 0, cached: 0, output: 0, thinking: 0 }, { batch })).toBe(0);
      }
    }
  });

  it("equals the design formula rounded up, with no float error", () => {
    fc.assert(
      fc.property(modelArb, usageArb, batchArb, (model, usage, batch) => {
        expect(BigInt(costMicros(model, usage, { batch }))).toBe(exactCostMicros(model, usage, batch));
      }),
      RUNS,
    );
  });

  it("never decreases when input, output or thinking tokens increase, or cached tokens are added", () => {
    const field = fc.constantFrom("input", "output", "thinking", "addCached" as const);
    fc.assert(
      fc.property(modelArb, usageArb, batchArb, field, count, (model, usage, batch, which, delta) => {
        const more: TokenUsage =
          which === "addCached"
            ? { ...usage, input: usage.input + delta, cached: usage.cached + delta }
            : { ...usage, [which]: usage[which] + delta };
        expect(costMicros(model, more, { batch })).toBeGreaterThanOrEqual(costMicros(model, usage, { batch }));
      }),
      RUNS,
    );
  });

  it("charges cached tokens no more than the same tokens uncached", () => {
    fc.assert(
      fc.property(modelArb, usageArb, batchArb, count, (model, usage, batch, extra) => {
        // Move up to `extra` of the prompt tokens from uncached to cached.
        const moved = Math.min(extra, usage.input - usage.cached);
        const moreCached = { ...usage, cached: usage.cached + moved };
        expect(costMicros(model, moreCached, { batch })).toBeLessThanOrEqual(costMicros(model, usage, { batch }));
        const allUncached = { ...usage, cached: 0 };
        expect(costMicros(model, usage, { batch })).toBeLessThanOrEqual(costMicros(model, allUncached, { batch }));
      }),
      RUNS,
    );
  });

  it("never costs more on the Batch API than on the standard API", () => {
    fc.assert(
      fc.property(modelArb, usageArb, (model, usage) => {
        expect(costMicros(model, usage, { batch: true })).toBeLessThanOrEqual(costMicros(model, usage));
      }),
      RUNS,
    );
  });
});
