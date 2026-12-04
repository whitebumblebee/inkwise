import { describe, expect, it } from "vitest";
import { summariseUsage, type UsageEventCounts } from "./usage.ts";

const ev = (model: string, over: Partial<UsageEventCounts> = {}): UsageEventCounts => ({
  route: "grammar",
  model,
  status: "ok",
  tokensIn: 1000,
  tokensCached: 0,
  tokensOut: 100,
  tokensThinking: 50,
  costMicros: 2000,
  ...over,
});

describe("summariseUsage", () => {
  it("totals calls, tokens, cost and cached share per route and model, sorted", () => {
    const rows = summariseUsage([
      ev("gemini-4-neon", { tokensCached: 800 }),
      ev("gemini-4-hydrogen"),
      ev("gemini-4-neon", { status: "provider_error", tokensIn: 0, tokensOut: 0, tokensThinking: 0, costMicros: 0 }),
    ]);
    expect(rows).toEqual([
      { route: "grammar", model: "gemini-4-hydrogen", calls: 1, failedCalls: 0, tokensIn: 1000, tokensCached: 0, tokensOut: 100, tokensThinking: 50, costMicros: 2000, cachedShare: 0 },
      { route: "grammar", model: "gemini-4-neon", calls: 2, failedCalls: 1, tokensIn: 1000, tokensCached: 800, tokensOut: 100, tokensThinking: 50, costMicros: 2000, cachedShare: 0.8 },
    ]);
  });

  it("reports a zero cached share, not NaN, when no input tokens were counted", () => {
    expect(summariseUsage([ev("m", { tokensIn: 0 })])[0]!.cachedShare).toBe(0);
  });

  it("returns no rows for no events", () => {
    expect(summariseUsage([])).toEqual([]);
  });
});
