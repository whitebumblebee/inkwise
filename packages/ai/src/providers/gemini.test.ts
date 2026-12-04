import { BlockedReason, FinishReason } from "@google/genai";
import { describe, expect, it } from "vitest";
import { isBlocked, usageOf } from "./gemini.ts";

describe("Gemini response reading", () => {
  it("maps usageMetadata to token counts, and reports none when a chunk has none", () => {
    expect(
      usageOf({
        usageMetadata: {
          promptTokenCount: 1000,
          cachedContentTokenCount: 800,
          candidatesTokenCount: 40,
          thoughtsTokenCount: 10,
        },
      }),
    ).toEqual({ input: 1000, cached: 800, output: 40, thinking: 10 });
    expect(usageOf({ usageMetadata: { promptTokenCount: 5 } })).toEqual({
      input: 5,
      cached: 0,
      output: 0,
      thinking: 0,
    });
    expect(usageOf({})).toBeUndefined();
  });

  it("reads a negative, NaN or infinite count as 0 and rounds a fraction up, never throwing", () => {
    expect(
      usageOf({
        usageMetadata: {
          promptTokenCount: -3,
          cachedContentTokenCount: Number.NaN,
          candidatesTokenCount: Number.POSITIVE_INFINITY,
          thoughtsTokenCount: Number.NEGATIVE_INFINITY,
        },
      }),
    ).toEqual({ input: 0, cached: 0, output: 0, thinking: 0 });
    expect(
      usageOf({
        usageMetadata: { promptTokenCount: 10.2, candidatesTokenCount: 3 },
      }),
    ).toEqual({
      input: 11,
      cached: 0,
      output: 3,
      thinking: 0,
    });
  });

  it("treats a prompt block reason or a SAFETY / PROHIBITED_CONTENT finish as blocked", () => {
    expect(
      isBlocked({ promptFeedback: { blockReason: BlockedReason.SAFETY } }),
    ).toBe(true);
    expect(
      isBlocked({ candidates: [{ finishReason: FinishReason.SAFETY }] }),
    ).toBe(true);
    expect(
      isBlocked({
        candidates: [{ finishReason: FinishReason.PROHIBITED_CONTENT }],
      }),
    ).toBe(true);
    expect(
      isBlocked({ candidates: [{ finishReason: FinishReason.STOP }] }),
    ).toBe(false);
    expect(
      isBlocked({ candidates: [{ finishReason: FinishReason.MAX_TOKENS }] }),
    ).toBe(false);
    expect(isBlocked({ candidates: [{}] })).toBe(false);
  });
});
