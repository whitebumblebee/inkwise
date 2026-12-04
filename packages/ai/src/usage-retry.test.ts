import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MemoryBudgetStore } from "./budget.ts";
import { Gateway, type UsageEvent, type UsageSink } from "./gateway.ts";
import type { ModelProvider } from "./provider.ts";
import {
  recordWithRetry,
  USAGE_WRITE_FAILED,
  type UsageFailureReporter,
} from "./usage-retry.ts";

// Requirement 14.6: a failed usage write is retried 3 times (after 50, 200 and 800 ms),
// then reported to Sentry with route, model and status only; the AI call still returns.

const CANARY_PROMPT = "CANARY-PROMPT-the-writer-drafted-this";
const CANARY_OUTPUT = "CANARY-OUTPUT-model-said-this";
const USER = "0193a1b2-0000-7000-8000-00000000000a";
const DRIVER_ERROR = `insert into usage_event failed for ${USER}: ${CANARY_PROMPT}`;

const event: UsageEvent = {
  env: "staging",
  route: "grammar",
  userId: USER,
  model: "gemini-4-neon",
  promptVersion: "grammar@v1+abcd1234",
  tokensIn: 10,
  tokensCached: 0,
  tokensOut: 5,
  tokensThinking: 0,
  costMicros: 42,
  latencyMs: 100,
  providerMs: 90,
  status: "ok",
  attempts: 1,
};

/** Fails the first `failures` writes, timestamping every attempt with the fake clock. */
function flakySink(failures: number): UsageSink & { at: number[]; written: UsageEvent[] } {
  const s = {
    at: [] as number[],
    written: [] as UsageEvent[],
    async record(e: UsageEvent) {
      s.at.push(Date.now());
      if (s.at.length <= failures) throw new Error(DRIVER_ERROR);
      s.written.push(e);
    },
  };
  return s;
}

function recordingReporter(): UsageFailureReporter & { calls: unknown[][] } {
  const r = {
    calls: [] as unknown[][],
    captureMessage: (...args: unknown[]) => void r.calls.push(args),
  };
  return r;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("recordWithRetry", () => {
  it("retries a failing sink 3 times at 50, 200 and 800 ms, then reports once and resolves", async () => {
    const sink = flakySink(Infinity);
    const report = recordingReporter();
    const p = recordWithRetry(sink, event, { sleep: realSleep, report });
    await vi.runAllTimersAsync();
    expect(await p).toBe(false);
    expect(sink.at).toEqual([0, 50, 250, 1050]);
    expect(report.calls).toEqual([
      [
        USAGE_WRITE_FAILED,
        { tags: { route: "grammar", model: "gemini-4-neon", status: "ok" } },
      ],
    ]);
  });

  it("stops retrying as soon as a write succeeds, and reports nothing", async () => {
    const sink = flakySink(2);
    const report = recordingReporter();
    const p = recordWithRetry(sink, event, { sleep: realSleep, report });
    await vi.runAllTimersAsync();
    expect(await p).toBe(true);
    expect(sink.at).toEqual([0, 50, 250]);
    expect(sink.written).toEqual([event]);
    expect(report.calls).toEqual([]);
  });

  it("sends a literal message and only the three tags: no user id, prompt, output or error text", async () => {
    const report = recordingReporter();
    const p = recordWithRetry(flakySink(Infinity), event, { sleep: realSleep, report });
    await vi.runAllTimersAsync();
    await p;
    const [message, context] = report.calls[0]!;
    expect(message).toBe("usage_event write failed");
    expect(Object.keys(context as object)).toEqual(["tags"]);
    expect(Object.keys((context as { tags: object }).tags).sort()).toEqual([
      "model",
      "route",
      "status",
    ]);
    const sent = JSON.stringify(report.calls);
    for (const leak of [USER, CANARY_PROMPT, "insert into", "grammar@v1"])
      expect(sent).not.toContain(leak);
  });
});

describe("Gateway with a failing usage sink", () => {
  it("still returns the AI result after the retries, and reports the failure once", async () => {
    const provider: ModelProvider = {
      generate: async () => ({
        status: "ok",
        json: { suggestions: [{ quote: CANARY_OUTPUT }] },
        usage: { input: 100, cached: 0, output: 10, thinking: 0 },
      }),
    };
    const sink = flakySink(Infinity);
    const report = recordingReporter();
    const gw = new Gateway({
      env: "staging",
      providers: { gemini: provider },
      budget: new MemoryBudgetStore(),
      usage: sink,
      report,
      now: () => Date.now(),
    });
    const run = gw.run({
      route: "grammar",
      userId: USER,
      model: "gemini-4-neon",
      promptVersion: "grammar@v1+abcd1234",
      parts: [
        { kind: "system", text: "s" },
        { kind: "target", text: CANARY_PROMPT },
      ],
      schema: z.object({ suggestions: z.array(z.object({ quote: z.string() })) }),
      jsonSchema: {},
      thinking: "LOW",
      maxOutputTokens: 100,
      timeoutMs: 5000,
    });
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.status).toBe("ok");
    expect(result.status === "ok" && result.data).toEqual({
      suggestions: [{ quote: CANARY_OUTPUT }],
    });
    expect(sink.at).toHaveLength(4);
    expect(report.calls).toEqual([
      [
        USAGE_WRITE_FAILED,
        { tags: { route: "grammar", model: "gemini-4-neon", status: "ok" } },
      ],
    ]);
    const sent = JSON.stringify(report.calls);
    for (const leak of [USER, CANARY_PROMPT, CANARY_OUTPUT]) expect(sent).not.toContain(leak);
  });

  it("still resolves a stream's done after the retries", async () => {
    const provider: ModelProvider = {
      generate: async () => {
        throw new Error("unused");
      },
      async *generateStream() {
        yield {
          text: '{"suggestions":[{"quote":"a"}]}',
          usage: { input: 10, cached: 0, output: 5, thinking: 0 },
        };
      },
    };
    const sink = flakySink(Infinity);
    const report = recordingReporter();
    const gw = new Gateway({
      env: "staging",
      providers: { gemini: provider },
      budget: new MemoryBudgetStore(),
      usage: sink,
      report,
      now: () => Date.now(),
    });
    const h = gw.stream({
      route: "grammar",
      userId: null,
      model: "gemini-4-neon",
      promptVersion: "grammar@v1+abcd1234",
      parts: [{ kind: "target", text: "x" }],
      itemsKey: "suggestions",
      itemSchema: z.object({ quote: z.string() }),
      jsonSchema: {},
      thinking: "LOW",
      maxOutputTokens: 100,
      timeoutMs: 5000,
    });
    const items: unknown[] = [];
    const consume = (async () => {
      for await (const i of h.items) items.push(i);
    })();
    await vi.runAllTimersAsync();
    const done = await h.done;
    await consume;
    expect(done.status).toBe("ok");
    expect(items).toEqual([{ quote: "a" }]);
    expect(sink.at).toHaveLength(4);
    expect(report.calls).toHaveLength(1);
  });
});
