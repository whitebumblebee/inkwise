import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryBudgetStore } from "./budget.ts";
import { ProviderUnavailableError } from "./errors.ts";
import { Gateway, type UsageEvent } from "./gateway.ts";
import type {
  ModelProvider,
  PromptPart,
  ProviderResult,
  StreamChunk,
} from "./provider.ts";

// Requirement 14.2 / 14.3: a usage event never carries prompt or response text. Every prompt
// part and every output string below is a unique marker; no serialised event may hold one.
const PARTS: PromptPart[] = [
  { kind: "system", text: "SYSTEM-MARKER-7f3a you are an editor" },
  { kind: "rubric", text: "RUBRIC-MARKER-91c2 rule list" },
  { kind: "genre", text: "GENRE-MARKER-0be4 blog pack" },
  { kind: "target", text: "TARGET-MARKER-c55d My draft sentence about Pune." },
];
const OUTPUTS = [
  "OUTPUT-MARKER-a11e",
  "OUTPUT-MARKER-b22f",
  "Rewrite: TARGET-MARKER-c55d",
];
const MARKERS = [...PARTS.map((p) => p.text), ...OUTPUTS];
const usage = { input: 1200, cached: 900, output: 60, thinking: 20 };

const Item = z.object({ quote: z.string() });
const Out = z.object({ suggestions: z.array(Item) });
const good = { suggestions: OUTPUTS.map((quote) => ({ quote })) };

function gatewayWith(provider: ModelProvider) {
  const events: UsageEvent[] = [];
  let t = 1_700_000_000_000;
  const gw = new Gateway({
    env: "staging",
    providers: { gemini: provider },
    budget: new MemoryBudgetStore(),
    usage: { record: async (e) => void events.push(e) },
    now: () => (t += 10),
    sleep: async () => {},
  });
  return { gw, events };
}

const base = {
  route: "grammar" as const,
  userId: "user-a",
  model: "gemini-4-neon",
  promptVersion: "grammar@v1+c57f0520",
  parts: PARTS,
  jsonSchema: {},
  thinking: "LOW" as const,
  maxOutputTokens: 400,
  timeoutMs: 5000,
};

function expectNoText(events: UsageEvent[]) {
  expect(events.length).toBeGreaterThan(0);
  const serialised = JSON.stringify(events);
  for (const marker of MARKERS) expect(serialised).not.toContain(marker);
  // Spot-check fragments too, in case a field held a slice of the text.
  for (const fragment of ["MARKER", "Pune", "draft sentence", "editor"])
    expect(serialised).not.toContain(fragment);
}

const generating = (results: (ProviderResult | Error)[]): ModelProvider => {
  let i = 0;
  return {
    async generate() {
      const r = results[Math.min(i++, results.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
  };
};

const streamingChunks = (cs: StreamChunk[]): ModelProvider => ({
  generate: () => Promise.reject(new Error("not used")),
  async *generateStream() {
    for (const c of cs) yield c;
  },
});

describe("usage events carry no prompt or response text", () => {
  it.each<[string, (ProviderResult | Error)[]]>([
    ["ok", [{ status: "ok", json: good, usage }]],
    ["invalid_output", [{ status: "ok", json: { wrong: OUTPUTS }, usage }]],
    ["blocked", [{ status: "blocked", usage }]],
    [
      "provider_error",
      [new ProviderUnavailableError("bad request", false, 400)],
    ],
  ])("run: %s", async (status, results) => {
    const { gw, events } = gatewayWith(generating(results));
    await gw.run({ ...base, schema: Out }).catch(() => undefined);
    expect(events.map((e) => e.status)).toEqual([status]);
    expectNoText(events);
  });

  it("stream: ok, with every item delivered", async () => {
    const text = JSON.stringify(good);
    const half = Math.floor(text.length / 2);
    const { gw, events } = gatewayWith(
      streamingChunks([
        { text: text.slice(0, half) },
        { text: text.slice(half), usage },
      ]),
    );
    const h = gw.stream({ ...base, itemsKey: "suggestions", itemSchema: Item });
    const got: string[] = [];
    for await (const item of h.items) got.push(item.quote);
    expect(got).toEqual(OUTPUTS);
    expect((await h.done).status).toBe("ok");
    expectNoText(events);
  });

  it("stream: cancelled after the first item", async () => {
    const all = JSON.stringify(good);
    const first = all.slice(0, all.indexOf("}") + 1); // one complete item, then a stall
    const { gw, events } = gatewayWith({
      generate: () => Promise.reject(new Error("not used")),
      async *generateStream() {
        yield { text: first, usage };
        await new Promise(() => {}); // the provider never sends more
      },
    });
    const h = gw.stream({ ...base, itemsKey: "suggestions", itemSchema: Item });
    for await (const _ of h.items) break;
    expect((await h.done).status).toBe("cancelled");
    expectNoText(events);
  });

  it("stream: invalid items dropped and a block", async () => {
    const dropped = gatewayWith(
      streamingChunks([
        {
          text: JSON.stringify({
            suggestions: OUTPUTS.map((x) => ({ nope: x })),
          }),
          usage,
        },
      ]),
    );
    const h = dropped.gw.stream({
      ...base,
      itemsKey: "suggestions",
      itemSchema: Item,
    });
    for await (const _ of h.items) void _;
    expect((await h.done).dropped).toBe(OUTPUTS.length);
    expectNoText(dropped.events);

    const blocked = gatewayWith(
      streamingChunks([{ text: OUTPUTS[0]!, blocked: true, usage }]),
    );
    const b = blocked.gw.stream({
      ...base,
      itemsKey: "suggestions",
      itemSchema: Item,
    });
    for await (const _ of b.items) void _;
    expect((await b.done).status).toBe("blocked");
    expectNoText(blocked.events);
  });
});
