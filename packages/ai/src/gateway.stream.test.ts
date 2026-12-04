import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BudgetExceededError, MemoryBudgetStore, type BudgetStore } from "./budget.ts";
import { costMicros, type TokenUsage } from "./cost.ts";
import {
  ModelNotOfferedError,
  PromptOrderError,
  ProviderUnavailableError,
  UnsupportedThinkingLevelError,
} from "./errors.ts";
import { Gateway, type StreamRequest, type UsageEvent } from "./gateway.ts";
import { MODELS, UnknownModelError } from "./models.ts";
import type { ModelProvider, ProviderRequest, StreamChunk } from "./provider.ts";

const Item = z.object({ quote: z.string() });
type Item = z.infer<typeof Item>;
const NEON = MODELS["gemini-4-neon"];
const DAY = "2023-11-14";
const u1: TokenUsage = { input: 1000, cached: 800, output: 40, thinking: 10 };
const u2: TokenUsage = { input: 1000, cached: 800, output: 100, thinking: 50 };

type Script = (req: ProviderRequest) => AsyncIterable<StreamChunk>;
type Fake = ModelProvider & { calls: number; requests: ProviderRequest[] };

/** A scripted stand-in for the model: one script per attempt (the last one repeats). */
function streaming(scripts: Script[]): Fake {
  const p: Fake = {
    calls: 0,
    requests: [],
    generate: () => Promise.reject(new Error("generate is not used by stream")),
    generateStream(req) {
      p.requests.push(req);
      return scripts[Math.min(p.calls++, scripts.length - 1)]!(req);
    },
  };
  return p;
}

/** Yields the given chunks in order. */
const chunks =
  (...cs: StreamChunk[]): Script =>
  async function* () {
    for (const c of cs) yield c;
  };

/** Fails the attempt before any chunk. */
const failing =
  (error: Error): Script =>
  // eslint-disable-next-line require-yield
  async function* () {
    throw error;
  };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function countingBudget() {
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

function setup(provider: ModelProvider, opts: { clock?: "tick" | "fake" } = {}) {
  const events: UsageEvent[] = [];
  const budget = countingBudget();
  let t = 1_700_000_000_000;
  const gw = new Gateway({
    env: "staging",
    providers: { gemini: provider },
    budget,
    usage: { record: async (e) => void events.push(e) },
    ...(opts.clock === "fake"
      ? { now: () => Date.now() }
      : { now: () => (t += 10), sleep: async () => {} }),
  });
  const req: StreamRequest<Item> = {
    route: "grammar",
    userId: "user-a",
    model: "gemini-4-neon",
    promptVersion: "grammar@v1+abcd1234",
    parts: [
      { kind: "system", text: "s" },
      { kind: "rubric", text: "r" },
      { kind: "genre", text: "g" },
      { kind: "target", text: "p" },
    ],
    itemsKey: "suggestions",
    itemSchema: Item,
    jsonSchema: {},
    thinking: "LOW",
    maxOutputTokens: 400,
    timeoutMs: 5000,
    estimatedInputTokens: 1200,
  };
  return { gw, events, budget, req };
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Gateway.stream", () => {
  it("yields each item as soon as it is complete, before the provider sends more", async () => {
    const gate = deferred();
    let served = 0;
    const p = streaming([
      async function* () {
        served = 1;
        yield { text: '{"suggestions":[{"quote":"a"},{"quo' };
        await gate.promise;
        served = 2;
        yield { text: 'te":"b"}]}', usage: u2 };
      },
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    const it = h.items[Symbol.asyncIterator]();
    const first = await Promise.race([
      it.next(),
      new Promise<"pending">((r) => setTimeout(() => r("pending"), 200)),
    ]);
    expect(first).toEqual({ value: { quote: "a" }, done: false });
    expect(served).toBe(1);
    gate.resolve();
    expect(await it.next()).toEqual({ value: { quote: "b" }, done: false });
    expect((await it.next()).done).toBe(true);
    const r = await h.done;
    expect(r.status).toBe("ok");
    expect(r.dropped).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "ok",
      attempts: 1,
      tokensIn: 1000,
      tokensCached: 800,
      tokensOut: 100,
      tokensThinking: 50,
      costMicros: costMicros(NEON, u2),
    });
  });

  it("sends the system part as the system instruction and the other parts in order", async () => {
    const p = streaming([chunks({ text: '{"suggestions":[]}', usage: u1 })]);
    const { gw, req } = setup(p);
    await gw.stream(req).done;
    expect(p.requests[0]).toMatchObject({
      system: "s",
      parts: ["r", "g", "p"],
      thinking: "LOW",
      maxOutputTokens: 400,
    });
    expect(p.requests[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("drops items that fail JSON.parse or the item schema and counts them", async () => {
    const p = streaming([
      chunks(
        { text: '{"suggestions":[{"quote":1},' },
        { text: '{"quote":"b"},{"quote":"c",}]}', usage: u1 },
      ),
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([{ quote: "b" }]);
    const r = await h.done;
    // The trailing comma makes the whole buffer invalid too, but an item was delivered.
    expect(r).toMatchObject({ status: "ok", dropped: 2 });
    expect(p.calls).toBe(1);
    expect(events).toHaveLength(1);
  });

  it("is ok with no items when the buffer is a valid empty list", async () => {
    const p = streaming([chunks({ text: '{"suggestions":[]}', usage: u1 })]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([]);
    expect((await h.done).status).toBe("ok");
    expect(p.calls).toBe(1);
    expect(events).toHaveLength(1);
  });

  it("retries a retryable error that happens before the first item", async () => {
    const p = streaming([
      failing(new ProviderUnavailableError("503", true, 503)),
      chunks({ text: '{"suggestions":[{"quote":"a"}]}', usage: u2 }),
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([{ quote: "a" }]);
    expect((await h.done).status).toBe("ok");
    expect(p.calls).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "ok", attempts: 2 });
  });

  it("does not retry once an item was delivered; ends provider_error and keeps the item", async () => {
    const p = streaming([
      async function* () {
        yield { text: '{"suggestions":[{"quote":"a"},', usage: u1 };
        throw new ProviderUnavailableError("503", true, 503);
      },
      chunks({ text: '{"suggestions":[{"quote":"a"},{"quote":"b"}]}' }),
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([{ quote: "a" }]);
    const r = await h.done;
    expect(r.status).toBe("provider_error");
    expect(r.error).toBeInstanceOf(ProviderUnavailableError);
    expect((r.error as ProviderUnavailableError).retryable).toBe(true);
    expect(p.calls).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "provider_error",
      attempts: 1,
      costMicros: costMicros(NEON, u1),
    });
  });

  it("does not retry a non-retryable error", async () => {
    const p = streaming([failing(new ProviderUnavailableError("400", false, 400))]);
    const { gw, events, req } = setup(p);
    const r = await gw.stream(req).done;
    expect(r.status).toBe("provider_error");
    expect(p.calls).toBe(1);
    expect(events).toHaveLength(1);
  });

  it("retries once when the buffer isn't the items object and nothing was yielded, then invalid_output", async () => {
    const p = streaming([chunks({ text: '{"nope":1}', usage: u1 })]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([]);
    const r = await h.done;
    expect(r.status).toBe("invalid_output");
    expect(p.calls).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "invalid_output",
      attempts: 2,
      tokensIn: 2000,
      costMicros: 2 * costMicros(NEON, u1),
    });
  });

  it("treats a safety block as a status, not an error", async () => {
    const p = streaming([chunks({ text: "", blocked: true, usage: u1 })]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    expect(await collect(h.items)).toEqual([]);
    const r = await h.done;
    expect(r.status).toBe("blocked");
    expect(r.error).toBeUndefined();
    expect(p.calls).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.costMicros).toBe(costMicros(NEON, u1));
  });

  it("on cancel: aborts the provider, ends the iterator, writes one cancelled event with the tokens so far", async () => {
    const signals: AbortSignal[] = [];
    const p = streaming([
      async function* (r) {
        signals.push(r.signal!);
        yield { text: '{"suggestions":[{"quote":"a"},', usage: u1 };
        await new Promise(() => {}); // hangs and ignores its signal
      },
    ]);
    const { gw, events, budget, req } = setup(p);
    const caller = new AbortController();
    const h = gw.stream({ ...req, signal: caller.signal });
    const got: Item[] = [];
    for await (const item of h.items) {
      got.push(item);
      caller.abort();
    }
    expect(got).toEqual([{ quote: "a" }]);
    const r = await h.done;
    expect(r.status).toBe("cancelled");
    expect(signals[0]!.aborted).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "cancelled",
      attempts: 1,
      tokensIn: u1.input,
      tokensOut: u1.output,
      tokensThinking: u1.thinking,
      costMicros: costMicros(NEON, u1),
    });
    expect(budget.inner.spentMicros(DAY, "staging")).toBe(costMicros(NEON, u1));
  });

  it("on cancel before any usage was reported, records the input estimate with zero output", async () => {
    const p = streaming([
      async function* () {
        yield { text: '{"suggestions":[' };
        await new Promise(() => {});
      },
    ]);
    const { gw, events, req } = setup(p);
    const caller = new AbortController();
    const h = gw.stream({ ...req, signal: caller.signal });
    setTimeout(() => caller.abort(), 20);
    expect(await collect(h.items)).toEqual([]);
    expect((await h.done).status).toBe("cancelled");
    expect(events).toHaveLength(1);
    const estimate = { input: 1200, cached: 0, output: 0, thinking: 0 };
    expect(events[0]).toMatchObject({
      tokensIn: 1200,
      tokensOut: 0,
      costMicros: costMicros(NEON, estimate),
    });
  });

  it("breaking out of the loop cancels the call", async () => {
    const signals: AbortSignal[] = [];
    const p = streaming([
      async function* (r) {
        signals.push(r.signal!);
        yield { text: '{"suggestions":[{"quote":"a"},', usage: u1 };
        await new Promise(() => {});
      },
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream(req);
    for await (const item of h.items) {
      expect(item).toEqual({ quote: "a" });
      break;
    }
    expect((await h.done).status).toBe("cancelled");
    expect(signals[0]!.aborted).toBe(true);
    expect(events).toHaveLength(1);
  });

  it("ends with a retryable timeout within timeout + 500 ms when the provider stalls mid-stream", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const signals: AbortSignal[] = [];
    const p = streaming([
      async function* (r) {
        signals.push(r.signal!);
        yield { text: '{"suggestions":[{"quote":"a"},', usage: u1 };
        await new Promise(() => {}); // ignores its signal
      },
    ]);
    const { gw, events, req } = setup(p, { clock: "fake" });
    const started = Date.now();
    const h = gw.stream(req);
    let settledAt: number | undefined;
    const done = h.done.then((r) => {
      settledAt = Date.now();
      return r;
    });
    const items = collect(h.items);
    await vi.advanceTimersByTimeAsync(req.timeoutMs + 500);
    const r = await done;
    expect(settledAt! - started).toBeLessThanOrEqual(req.timeoutMs + 500);
    expect(await items).toEqual([{ quote: "a" }]);
    expect(r.status).toBe("timeout");
    expect((r.error as ProviderUnavailableError).retryable).toBe(true);
    expect(signals[0]!.aborted).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "timeout",
      attempts: 1,
      providerMs: req.timeoutMs,
      costMicros: costMicros(NEON, u1),
    });
  });

  it("refuses over the budget without calling the provider and writes one budget_exceeded event", async () => {
    const p = streaming([chunks({ text: '{"suggestions":[]}' })]);
    const { gw, events, req } = setup(p);
    const h = gw.stream({ ...req, estimatedInputTokens: 400_000 });
    expect(await collect(h.items)).toEqual([]);
    const r = await h.done;
    expect(r.status).toBe("budget_exceeded");
    expect(r.error).toBeInstanceOf(BudgetExceededError);
    expect(p.calls).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "budget_exceeded", costMicros: 0 });
  });

  it("throws refusals synchronously, before the budget or the provider", () => {
    const p = streaming([chunks({ text: '{"suggestions":[]}' })]);
    const { gw, events, budget, req } = setup(p);
    const [system, rubric, genre, target] = req.parts;
    expect(() =>
      gw.stream({ ...req, parts: [system!, genre!, rubric!, target!] }),
    ).toThrow(PromptOrderError);
    expect(() => gw.stream({ ...req, model: "gpt-unknown" })).toThrow(
      UnknownModelError,
    );
    expect(() => gw.stream({ ...req, thinking: "MINIMAL" as never })).toThrow(
      UnsupportedThinkingLevelError,
    );
    expect(() =>
      gw.stream({ ...req, model: "gemini-4-hydrogen", userChoice: true }),
    ).toThrow(ModelNotOfferedError);
    const noStream = new Gateway({
      env: "staging",
      providers: { gemini: { generate: p.generate } },
      budget,
      usage: { record: async (e) => void events.push(e) },
    });
    expect(() => noStream.stream(req)).toThrow(/can't stream/);
    expect(p.calls).toBe(0);
    expect(budget.reserves).toBe(0);
    expect(events).toHaveLength(0);
  });

  it.each([
    ["ok", [chunks({ text: '{"suggestions":[{"quote":"a"}]}', usage: u2 })]],
    ["invalid_output", [chunks({ text: "not json", usage: u1 })]],
    ["blocked", [chunks({ text: "", blocked: true, usage: u1 })]],
    [
      "provider_error",
      [
        async function* () {
          yield { text: '{"suggestions":[{"quote":"a"},', usage: u1 };
          throw new ProviderUnavailableError("500", true, 500);
        },
      ],
    ],
  ] as [string, Script[]][])(
    "status %s: one usage event, and the reservation settles at its cost",
    async (status, scripts) => {
      const { gw, events, budget, req } = setup(streaming(scripts));
      const h = gw.stream(req);
      await collect(h.items);
      expect((await h.done).status).toBe(status);
      expect(events).toHaveLength(1);
      expect(events[0]!.costMicros).toBeGreaterThan(0);
      expect(budget.inner.spentMicros(DAY, "staging")).toBe(events[0]!.costMicros);
    },
  );

  it("never puts prompt or response text in the usage event", async () => {
    const p = streaming([
      chunks({ text: '{"suggestions":[{"quote":"Ravi\'s secret"}]}', usage: u1 }),
    ]);
    const { gw, events, req } = setup(p);
    const h = gw.stream({
      ...req,
      parts: [req.parts[0]!, { kind: "target", text: "My secret novel draft about Ravi" }],
    });
    await collect(h.items);
    await h.done;
    expect(JSON.stringify(events)).not.toContain("Ravi");
  });
});
