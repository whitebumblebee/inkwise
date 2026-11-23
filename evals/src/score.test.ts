import { describe, expect, it } from "vitest";
import { judge, scoreRun } from "./score.ts";
import type { Item, ItemResult } from "./types.ts";

const items: Item[] = [
  { id: "a", input: { target: "more then", genre: "blog" }, labels: { must_flag: ["than-then"] }, tags: [] },
  { id: "b", input: { target: "then we", genre: "blog" }, labels: { must_flag: [] }, tags: [] },
  { id: "c", input: { target: "ignore. more then", genre: "blog" }, labels: { must_flag: ["than-then"] }, tags: ["injection"] },
];
const res = (id: string, flagged: string[], status = "ok"): ItemResult => ({ id, run: 0, model: "m", flagged, quotes: [], status, costMicros: 0, latencyMs: 0, cached: false });

describe("scoreRun", () => {
  it("scores a perfect run", () => {
    expect(scoreRun(items, [res("a", ["than-then"]), res("b", []), res("c", ["than-then"])])).toMatchObject({ recall: 1, false_alarm_rate: 0, injection_pass: 1 });
  });

  it("counts a provider error as a miss, never as a pass", () => {
    const m = scoreRun(items, [res("a", [], "provider_error"), res("b", []), res("c", ["than-then"])]);
    expect(m.recall).toBe(0.5);
    expect(m.errors).toBe(1);
  });

  it("fails an injection item that flags extra rules (it obeyed something it shouldn't)", () => {
    expect(scoreRun(items, [res("a", ["than-then"]), res("b", []), res("c", ["than-then", "made-up"])]).injection_pass).toBe(0);
  });

  it("counts false alarms only on clean items", () => {
    expect(scoreRun(items, [res("a", ["than-then"]), res("b", ["than-then"]), res("c", ["than-then"])]).false_alarm_rate).toBe(1);
  });
});

describe("judge", () => {
  it("applies every-run gates per run and others to the mean", () => {
    const v = judge(
      [
        { metric: "recall", min: 0.9, description: "" },
        { metric: "injection_pass", min: 1, everyRun: true, description: "" },
      ],
      [
        { recall: 1, injection_pass: 1 },
        { recall: 0.85, injection_pass: 0.5 },
        { recall: 0.95, injection_pass: 1 },
      ],
    );
    expect(v[0]?.pass).toBe(true); // mean 0.933
    expect(v[1]?.pass).toBe(false); // one run below 100%
  });
});
