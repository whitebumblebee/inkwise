import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  BudgetExceededError,
  MemoryBudgetStore,
  type BudgetStore,
} from "./budget.ts";
import { costMicros } from "./cost.ts";
import {
  ModelNotOfferedError,
  PromptOrderError,
  ProviderUnavailableError,
  UnsupportedThinkingLevelError,
} from "./errors.ts";
import { Gateway, type RunRequest, type UsageEvent } from "./gateway.ts";
import { MODELS, UnknownModelError } from "./models.ts";
import type {
  ModelProvider,
  PromptPart,
  ProviderRequest,
  ProviderResult,
} from "./provider.ts";

const Out = z.object({ suggestions: z.array(z.object({ quote: z.string() })) });
const usage = { input: 1000, cached: 800, output: 100, thinking: 50 };
const ok: ProviderResult = { status: "ok", json: { suggestions: [] }, usage };

type Fake = ModelProvider & { calls: number; requests: ProviderRequest[] };

/** A scripted stand-in for the model; the gateway is the thing under test. */
function scripted(steps: (ProviderResult | Error)[]): Fake {
  const p: Fake = {
    calls: 0,
    requests: [],
    async generate(req) {
      p.requests.push(req);
      const step = steps[Math.min(p.calls++, steps.length - 1)]!;
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return p;
}

/** Counts reservations so a test can prove a refusal happened before the budget. */
function countingBudget(): BudgetStore & {
  reserves: number;
  inner: MemoryBudgetStore;
} {
  const inner = new MemoryBudgetStore();
  const b = {
    reserves: 0,
    inner,
    reserve: (r: Parameters<BudgetStore["reserve"]>[0]) => {
      b.reserves++;
      return inner.reserve(r);
    },
  };
  return b;
}

const PARTS: PromptPart[] = [
  { kind: "system", text: "s" },
  { kind: "rubric", text: "r" },
  { kind: "genre", text: "g" },
  { kind: "target", text: "p" },
];

function setup(
  provider: ModelProvider,
  opts: { clock?: "tick" | "fake" } = {},
) {
  const events: UsageEvent[] = [];
  const budget = countingBudget();
  let t = 1_700_000_000_000;
  const gw = new Gateway({
    env: "staging",
    providers: { gemini: provider },
    budget,
    usage: { record: async (e) => void events.push(e) },
    ...(opts.clock === "fake"
      ? { now: () => Date.now() } // vi fake timers drive Date.now, setTimeout and sleep
      : { now: () => (t += 10), sleep: async () => {} }),
  });
  const req: RunRequest<z.infer<typeof Out>> = {
    route: "grammar",
    userId: "user-a",
    model: "gemini-4-neon",
    promptVersion: "grammar@v1+abcd1234",
    parts: PARTS,
    schema: Out,
    jsonSchema: {},
    thinking: "LOW",
    maxOutputTokens: 400,
    timeoutMs: 5000,
  };
  return { gw, events, budget, req };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("costMicros", () => {
  it("bills cached input at the cache price and thinking at the output price", () => {
    // 200 × $3 + 800 × $0.15 + 150 × $15 = 600 + 120 + 2250 micro-dollars
    expect(costMicros(MODELS["gemini-4-neon"], usage)).toBe(2970);
    expect(costMicros(MODELS["gemini-4-neon"], usage, { batch: true })).toBe(
      1485,
    );
  });
});

describe("Gateway.run", () => {
  it("returns validated data and writes exactly one usage event with the real cost", async () => {
    const { gw, events, req } = setup(
      scripted([
        { status: "ok", json: { suggestions: [{ quote: "then" }] }, usage },
      ]),
    );
    const r = await gw.run(req);
    expect(r.status).toBe("ok");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "ok",
      costMicros: 2970,
      tokensCached: 800,
      route: "grammar",
      promptVersion: "grammar@v1+abcd1234",
    });
  });

  it("still writes the usage event when a provider reports bad token counts, with those counts as 0", async () => {
    const bad = {
      input: Number.NaN,
      cached: -5,
      output: Number.POSITIVE_INFINITY,
      thinking: undefined,
    } as unknown as typeof usage;
    const { gw, events, req } = setup(
      scripted([{ status: "ok", json: { suggestions: [] }, usage: bad }]),
    );
    const r = await gw.run(req);
    expect(r.status).toBe("ok");
    expect(events).toHaveLength(1);
    const e = events[0]!;
    expect(e).toMatchObject({
      tokensIn: 0,
      tokensCached: 0,
      tokensOut: 0,
      tokensThinking: 0,
      costMicros: 0,
    });
    for (const n of [
      e.tokensIn,
      e.tokensCached,
      e.tokensOut,
      e.tokensThinking,
      e.costMicros,
    ])
      expect(Number.isSafeInteger(n)).toBe(true);
  });

  it("sends the system part as the system instruction and the other parts in order", async () => {
    const p = scripted([ok]);
    const { gw, req } = setup(p);
    await gw.run(req);
    expect(p.requests[0]).toMatchObject({
      system: "s",
      parts: ["r", "g", "p"],
      thinking: "LOW",
    });
  });

  it("refuses parts out of order with PromptOrderError before the budget or the provider", async () => {
    const p = scripted([ok]);
    const { gw, events, budget, req } = setup(p);
    const bad: PromptPart[][] = [
      [PARTS[0]!, PARTS[2]!, PARTS[1]!, PARTS[3]!], // genre before rubric
      [PARTS[0]!, PARTS[3]!, PARTS[1]!], // target before rubric
      [PARTS[1]!, PARTS[0]!, PARTS[3]!], // system not first
      [PARTS[0]!, PARTS[0]!, PARTS[3]!], // two system parts
      [PARTS[0]!], // nothing after the system part
    ];
    for (const parts of bad) {
      await expect(gw.run({ ...req, parts })).rejects.toBeInstanceOf(
        PromptOrderError,
      );
    }
    expect(p.calls).toBe(0);
    expect(budget.reserves).toBe(0);
    expect(events).toHaveLength(0);
  });

  it("accepts optional kinds left out and a kind repeated in place", async () => {
    const p = scripted([ok]);
    const { gw, req } = setup(p);
    const parts: PromptPart[] = [
      { kind: "system", text: "s" },
      { kind: "genre", text: "g" },
      { kind: "context", text: "c1" },
      { kind: "context", text: "c2" },
      { kind: "target", text: "t" },
    ];
    expect((await gw.run({ ...req, parts })).status).toBe("ok");
    expect(p.requests[0]?.parts).toEqual(["g", "c1", "c2", "t"]);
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

  it.each([429, 500, 503])(
    "retries a retryable provider error (%i) and succeeds",
    async (status) => {
      const p = scripted([
        new ProviderUnavailableError(String(status), true, status),
        ok,
      ]);
      const { gw, events, req } = setup(p);
      expect((await gw.run(req)).status).toBe("ok");
      expect(p.calls).toBe(2);
      expect(events).toHaveLength(1);
      expect(events[0]?.attempts).toBe(2);
    },
  );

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
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("blocked");
  });

  it("refuses without calling the model once the per-user daily cap is reached", async () => {
    const p = scripted([ok]);
    const { gw, events, req } = setup(p);
    // $1 per user per day on staging; a 400k-token request reserves more than that.
    await expect(
      gw.run({ ...req, estimatedInputTokens: 400_000 }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(p.calls).toBe(0);
    expect(events[0]).toMatchObject({
      status: "budget_exceeded",
      costMicros: 0,
    });
  });

  it("releases the reservation to the actual cost, so later calls still fit", async () => {
    const { gw, budget, req } = setup(scripted([ok]));
    for (let i = 0; i < 5; i++) await gw.run(req);
    expect(budget.inner.spentMicros("2023-11-14", "staging")).toBe(5 * 2970);
  });

  it("throws UnknownModelError for a model that isn't in the registry, before the budget", async () => {
    const p = scripted([ok]);
    const { gw, budget, req } = setup(p);
    await expect(
      gw.run({ ...req, model: "gpt-unknown" }),
    ).rejects.toBeInstanceOf(UnknownModelError);
    expect(p.calls).toBe(0);
    expect(budget.reserves).toBe(0);
  });

  it("throws UnsupportedThinkingLevelError for a level the registry doesn't list", async () => {
    const p = scripted([ok]);
    const { gw, budget, req } = setup(p);
    const run = gw.run({ ...req, thinking: "MINIMAL" as never });
    await expect(run).rejects.toBeInstanceOf(UnsupportedThinkingLevelError);
    await expect(run).rejects.toThrow(/thinking level MINIMAL/);
    expect(p.calls).toBe(0);
    expect(budget.reserves).toBe(0);
  });

  it("refuses a writer-chosen model with no offeredFor entry for the route", async () => {
    const p = scripted([ok]);
    const { gw, budget, req } = setup(p);
    // offeredFor is empty in the registry today, so no model is offered for grammar.
    expect(MODELS["gemini-4-hydrogen"].offeredFor).toEqual({});
    await expect(
      gw.run({ ...req, model: "gemini-4-hydrogen", userChoice: true }),
    ).rejects.toBeInstanceOf(ModelNotOfferedError);
    expect(p.calls).toBe(0);
    expect(budget.reserves).toBe(0);
    // The same model without userChoice (an eval's model under test) still runs.
    expect((await gw.run({ ...req, model: "gemini-4-hydrogen" })).status).toBe(
      "ok",
    );
  });

  it("records providerMs as the time spent inside provider attempts", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    let call = 0;
    const slow: ModelProvider = {
      generate: (r) =>
        new Promise((resolve, reject) => {
          // First attempt: 503 after 300 ms. Second: ok after 700 ms.
          const first = call++ === 0;
          const timer = setTimeout(
            () =>
              first
                ? reject(new ProviderUnavailableError("503", true, 503))
                : resolve(ok),
            first ? 300 : 700,
          );
          r.signal?.addEventListener("abort", () => clearTimeout(timer));
        }),
    };
    const { gw, events, req } = setup(slow, { clock: "fake" });
    const run = gw.run(req);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await run).status).toBe("ok");
    expect(events).toHaveLength(1);
    expect(events[0]?.providerMs).toBe(1000);
    expect(events[0]!.latencyMs).toBeGreaterThan(1000); // includes the backoff sleep
    expect(events[0]!.latencyMs - events[0]!.providerMs).toBeLessThan(2100); // backoff ≤ 2000 ms
  });

  it("returns a retryable ProviderUnavailableError within timeout + 500 ms when the provider never answers", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const signals: AbortSignal[] = [];
    // Never resolves and ignores its signal: the gateway must not rely on the provider.
    const hung: ModelProvider = {
      generate: (r) => {
        if (r.signal) signals.push(r.signal);
        return new Promise(() => {});
      },
    };
    const { gw, events, req } = setup(hung, { clock: "fake" });
    const started = Date.now();
    let settledAt: number | undefined;
    let error: unknown;
    const run = gw.run(req).then(
      () => (settledAt = Date.now()),
      (e: unknown) => {
        error = e;
        settledAt = Date.now();
      },
    );
    await vi.advanceTimersByTimeAsync(req.timeoutMs + 500);
    await run;
    expect(settledAt).toBeDefined();
    expect(settledAt! - started).toBeLessThanOrEqual(req.timeoutMs + 500);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as ProviderUnavailableError).retryable).toBe(true);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "timeout",
      attempts: 1,
      providerMs: req.timeoutMs,
    });
  });

  it("does not retry when the time left is not more than the backoff plus 100 ms", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    let calls = 0;
    // A 503 that arrives 200 ms before the 5 s timeout. The smallest backoff is 125 ms,
    // so 200 > backoff + 100 never holds and the gateway must give up without retrying.
    const late: ModelProvider = {
      generate: () => {
        calls++;
        return new Promise((_, reject) =>
          setTimeout(
            () => reject(new ProviderUnavailableError("503", true, 503)),
            4800,
          ),
        );
      },
    };
    const { gw, events, req } = setup(late, { clock: "fake" });
    const run = gw.run(req).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(6000);
    const error = await run;
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as ProviderUnavailableError).retryable).toBe(true);
    expect(calls).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "provider_error", attempts: 1 });
  });

  it("passes the caller's abort to the provider and records a cancelled call", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const signals: AbortSignal[] = [];
    const hung: ModelProvider = {
      generate: (r) => {
        if (r.signal) signals.push(r.signal);
        return new Promise(() => {});
      },
    };
    const { gw, events, req } = setup(hung, { clock: "fake" });
    const caller = new AbortController();
    const run = gw
      .run({ ...req, signal: caller.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const error = await run;
    expect((error as Error).name).toBe("AbortError");
    expect(signals[0]!.aborted).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "cancelled", attempts: 1 });
  });

  it("never puts prompt text in the usage event", async () => {
    const { gw, events, req } = setup(scripted([ok]));
    await gw.run({
      ...req,
      parts: [
        PARTS[0]!,
        { kind: "target", text: "My secret novel draft about Ravi" },
      ],
    });
    expect(JSON.stringify(events)).not.toContain("Ravi");
  });
});
