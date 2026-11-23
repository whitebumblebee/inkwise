import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INITIAL_HELP_STATE,
  levelIndex,
  reduce,
  replay,
  type HelpEvent,
} from "./machine.ts";

const DAY = 24 * 60 * 60 * 1000;
const kinds = ["fixed_self", "accepted_rewrite", "repeat", "ai_written"] as const;

/** Events in time order across about 60 days. */
const events = fc
  .array(
    fc.record({ kind: fc.constantFrom(...kinds), at: fc.integer({ min: 0, max: 60 * DAY }) }),
    { maxLength: 200 },
  )
  .map((es) => [...es].sort((a, b) => a.at - b.at) as HelpEvent[]);

describe("help-level state machine", () => {
  it("never skips a level: each event moves at most one step", () => {
    fc.assert(
      fc.property(events, (es) => {
        let state = INITIAL_HELP_STATE;
        for (const e of es) {
          const next = reduce(state, e);
          expect(Math.abs(levelIndex(next.level) - levelIndex(state.level))).toBeLessThanOrEqual(1);
          state = next;
        }
      }),
    );
  });

  it("AI-written text and accepted rewrites alone can never cause mastery or any move up", () => {
    const noSelfFix = events.map((es) => es.filter((e) => e.kind !== "fixed_self"));
    fc.assert(
      fc.property(noSelfFix, (es) => {
        const s = replay(es);
        expect(s.level).toBe(1);
      }),
    );
  });

  it("AI-written events never change the state", () => {
    fc.assert(
      fc.property(events, fc.integer({ min: 0, max: 60 * DAY }), (es, at) => {
        const s = replay(es);
        expect(reduce(s, { kind: "ai_written", at })).toEqual(s);
      }),
    );
  });

  it("mastery needs evidence: self-fixes on at least 3 distinct days per level", () => {
    fc.assert(
      fc.property(events, (es) => {
        const s = replay(es);
        if (s.level === "mastered") {
          const fixDays = new Set(es.filter((e) => e.kind === "fixed_self").map((e) => Math.floor(e.at / DAY)));
          expect(fixDays.size).toBeGreaterThanOrEqual(3);
        }
      }),
    );
  });

  it("moving down is possible: 3 repeats in a week drop one level", () => {
    const up: HelpEvent[] = [0, 1, 2, 2, 2].map((d) => ({ kind: "fixed_self", at: d * DAY }));
    const atLevel2 = replay(up);
    expect(atLevel2.level).toBe(2);
    const down = replay([
      ...up,
      { kind: "repeat", at: 3 * DAY },
      { kind: "repeat", at: 4 * DAY },
      { kind: "repeat", at: 5 * DAY },
    ]);
    expect(down.level).toBe(1);
  });

  it("repeats spread over more than a week don't move help down", () => {
    const up: HelpEvent[] = [0, 1, 2, 2, 2].map((d) => ({ kind: "fixed_self", at: d * DAY }));
    const s = replay([
      ...up,
      { kind: "repeat", at: 3 * DAY },
      { kind: "repeat", at: 11 * DAY },
      { kind: "repeat", at: 19 * DAY },
    ]);
    expect(s.level).toBe(2);
  });
});
