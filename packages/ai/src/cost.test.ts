import { describe, expect, it } from "vitest";
import { cleanUsage, costMicros, tokenCount, type TokenUsage } from "./cost.ts";
import { MODELS } from "./models.ts";

const NEON = MODELS["gemini-4-neon"];
const BAD = [-1, -1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined];

describe("invalid provider token counts (product-owner decision)", () => {
  it("treats negative, NaN, ±Infinity and missing counts as 0", () => {
    for (const bad of BAD) expect(tokenCount(bad)).toBe(0);
    expect(tokenCount("12")).toBe(0);
    expect(tokenCount(0)).toBe(0);
    expect(tokenCount(42)).toBe(42);
  });

  it("rounds a non-integer positive count up, like the cost", () => {
    expect(tokenCount(1.2)).toBe(2);
    expect(tokenCount(0.0001)).toBe(1);
  });

  it("cleans every field and fills missing ones with 0", () => {
    expect(cleanUsage({ input: Number.NaN, output: 7 })).toEqual({ input: 0, cached: 0, output: 7, thinking: 0 });
    expect(cleanUsage(undefined)).toEqual({ input: 0, cached: 0, output: 0, thinking: 0 });
  });

  it("gives a safe non-negative integer cost for any bad count in any field, never throwing", () => {
    const fields: (keyof TokenUsage)[] = ["input", "cached", "output", "thinking"];
    for (const field of fields) {
      for (const bad of BAD) {
        const usage = { input: 100, cached: 10, output: 20, thinking: 5, [field]: bad } as TokenUsage;
        for (const batch of [false, true]) {
          const cost = costMicros(NEON, usage, { batch });
          expect(Number.isSafeInteger(cost)).toBe(true);
          expect(cost).toBeGreaterThanOrEqual(0);
          // Same as the field being 0.
          expect(cost).toBe(costMicros(NEON, { ...usage, [field]: 0 }, { batch }));
        }
      }
    }
  });

  it("charges nothing when every count is bad", () => {
    const usage = { input: -5, cached: Number.NaN, output: Number.NEGATIVE_INFINITY, thinking: undefined } as unknown as TokenUsage;
    expect(costMicros(NEON, usage)).toBe(0);
  });
});
