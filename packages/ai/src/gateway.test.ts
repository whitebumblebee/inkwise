import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetExceededError, MemoryBudgetStore } from "./budget.ts";
import { costMicros } from "./cost.ts";
import { Gateway, type UsageEvent } from "./gateway.ts";
import { MODELS } from "./models.ts";
import { ProviderUnavailableError, type ModelProvider, type ProviderResult } from "./provider.ts";

const Out = z.object({ suggestions: z.array(z.object({ quote: z.string() })) });
const usage = { input: 1000, cached: 800, output: 100, thinking: 50 };

/** A scripted stand-in for the model; the gateway is the thing under test. */
function scripted(steps: (ProviderResult | Error)[]): ModelProvider & { calls: number } {
  const p = {
    calls: 0,
    async generate() {
      const step = steps[Math.min(p.calls++, steps.length - 1)]!;
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return p;
}

function setup(provider: ModelProvider, env: "staging" | "local" = "staging") {
  const events: UsageEvent[] = [];
  const budget = new MemoryBudgetStore();
  let t = 1_700_000_000_000;
  const gw = new Gateway({
    env,
    providers: { gemini: provider },
    budget,
    usage: { record: async (e) => void events.push(e) },
    now: () => (t += 10),
    sleep: async () => {},
  });
  const req = {
    route: "grammar" as const,
    userId: "user-a",
    model: "gemini-4-neon",
    promptVersion: "grammar@v1+abcd1234",
    system: "s",
    parts: ["p"],
    schema: Out,
    jsonSchema: {},
    thinking: "LOW" as const,
    maxOutputTokens: 400,
    timeoutMs: 5000,
  };
  return { gw, events, budget, req };
}

describe("costMicros", () => {
  it("bills cached input at the cache price and thinking at the output price", () => {
    // 200 × $3 + 800 × $0.15 + 150 × $15 = 600 + 120 + 2250 micro-dollars
    expect(costMicros(MODELS["gemini-4-neon"], usage)).toBe(2970);
    expect(costMicros(MODELS["gemini-4-neon"], usage, { batch: true })).toBe(1485);
  });
});

describe("Gateway.run", () => {
  it("returns validated data and writes exactly one usage event with the real cost", async () => {
    const { gw, events, req } = setup(scripted([{ status: "ok", json: { suggestions: [{ quote: "then" }] }, usage }]));
    const r = await gw.run(req);
    expect(r.status).toBe("ok");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "ok", costMicros: 2970, tokensCached: 800, route: "grammar", promptVersion: "grammar@v1+abcd1234" });
  });

  it("retries once on invalid output, then reports invalid_output and counts both calls' cost", async () => {
    const p = scripted([{ status: "ok", json: { nope: 1 }, usage }]);
    const { gw, events, req } = setup(p);
    const r = await gw.run(req);
    expect(r.status).toBe("invalid_output");
    expect(p.calls).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0]?.costMicros).toBe(2 * 2970);
  });

  it("retries a retryable provider error and succeeds", async () => {
    const p = scripted([new ProviderUnavailableError("429", true, 429), { status: "ok", json: { suggestions: [] }, usage }]);
    const { gw, events, req } = setup(p);
    expect((await gw.run(req)).status).toBe("ok");
    expect(events[0]?.attempts).toBe(2);
  });

  it("does not retry a non-retryable error, and still records the failure", async () => {
    const p = scripted([new ProviderUnavailableError("400", false, 400)]);
    const { gw, events, req } = setup(p);
    await expect(gw.run(req)).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(p.calls).toBe(1);
    expect(events[0]?.status).toBe("provider_error");
  });

  it("treats a safety block as a result, not an error", async () => {
    const { gw, events, req } = setup(scripted([{ status: "blocked", usage }]));
    expect((await gw.run(req)).status).toBe("blocked");
    expect(events[0]?.status).toBe("blocked");
  });

  it("refuses without calling the model once the per-user daily cap is reached", async () => {
    const p = scripted([{ status: "ok", json: { suggestions: [] }, usage }]);
    const { gw, events, req } = setup(p);
    // $1 per user per day on staging; a 400k-token request reserves more than that.
    await expect(gw.run({ ...req, estimatedInputTokens: 400_000 })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(p.calls).toBe(0);
    expect(events[0]).toMatchObject({ status: "budget_exceeded", costMicros: 0 });
  });

  it("releases the reservation to the actual cost, so later calls still fit", async () => {
    const { gw, budget, req } = setup(scripted([{ status: "ok", json: { suggestions: [] }, usage }]));
    for (let i = 0; i < 5; i++) await gw.run(req);
    expect(budget.spentMicros("2023-11-14", "staging")).toBe(5 * 2970);
  });

  it("rejects a model that isn't in the registry and a thinking level the model rejects", async () => {
    const { gw, req } = setup(scripted([{ status: "ok", json: { suggestions: [] }, usage }]));
    await expect(gw.run({ ...req, model: "gpt-unknown" })).rejects.toThrow(/not in the registry/);
    await expect(gw.run({ ...req, thinking: "MINIMAL" as never })).rejects.toThrow(/thinking level/);
  });

  it("never puts prompt text in the usage event", async () => {
    const { gw, events, req } = setup(scripted([{ status: "ok", json: { suggestions: [] }, usage }]));
    await gw.run({ ...req, parts: ["My secret novel draft about Ravi"] });
    expect(JSON.stringify(events)).not.toContain("Ravi");
  });
});
