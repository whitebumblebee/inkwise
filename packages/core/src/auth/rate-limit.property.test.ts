// Feature: 01-foundation, Property 2: Magic-link rate limit never exceeds five per fifteen minutes
//
// For all request timelines for one email (non-decreasing timestamps, with gaps that hit
// 0, 899 999, 900 000 and 900 001 ms often), replaying them through `allowedToSend` where
// each allowed send stores a token expiring at `t + 900 s`:
//   - every half-open 15-minute window [s, s + 900 s) contains at most 5 allowed sends;
//   - each decision equals an independent model over send times: refuse iff at least 5
//     earlier allowed sends happened less than 900 s ago (so no spurious refusals);
//   - the decision doesn't depend on the order of the stored tokens, and expired tokens
//     kept in the list never count.
//
// **Validates: Requirements 1.14**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAGIC_LINK_MAX_UNEXPIRED,
  MAGIC_LINK_TTL_SECONDS,
  allowedToSend,
} from "./rate-limit.ts";

// Literal constants for the model, so a change to the exported values is caught too.
const WINDOW_MS = 900_000;
const MAX_IN_WINDOW = 5;
const START = Date.UTC(2026, 11, 1, 10, 0, 0);

/** Gaps between requests, biased towards the expiry boundary and bursts. */
const gapArb = fc.oneof(
  fc.constantFrom(0, 1, WINDOW_MS - 1, WINDOW_MS, WINDOW_MS + 1),
  fc.integer({ min: 0, max: 60_000 }),
  fc.integer({ min: 0, max: 2 * WINDOW_MS }),
);

const timelineArb = fc
  .array(gapArb, { minLength: 1, maxLength: 60 })
  .map((gaps) => {
    let t = START;
    return gaps.map((g) => (t += g));
  });

interface Replay {
  requests: number[];
  decisions: boolean[];
  sends: number[];
}

/** Replays a timeline through the real decision function. Expired tokens are kept. */
function replay(requests: number[], order: (xs: Date[]) => Date[] = (xs) => xs): Replay {
  const expiries: Date[] = [];
  const decisions: boolean[] = [];
  const sends: number[] = [];
  for (const t of requests) {
    const ok = allowedToSend(order([...expiries]), new Date(t));
    decisions.push(ok);
    if (ok) {
      sends.push(t);
      expiries.push(new Date(t + MAGIC_LINK_TTL_SECONDS * 1000));
    }
  }
  return { requests, decisions, sends };
}

/** Independent model over send times (not expiry times). */
function modelAllows(previousSends: readonly number[], now: number): boolean {
  const recent = previousSends.filter((s) => now - s < WINDOW_MS).length;
  return recent < MAX_IN_WINDOW;
}

describe("Property 2: Magic-link rate limit never exceeds five per fifteen minutes", () => {
  it("uses the limits the model assumes", () => {
    expect(MAGIC_LINK_TTL_SECONDS * 1000).toBe(WINDOW_MS);
    expect(MAGIC_LINK_MAX_UNEXPIRED).toBe(MAX_IN_WINDOW);
  });

  it("never allows more than 5 sends in any 15-minute window", () => {
    fc.assert(
      fc.property(timelineArb, (requests) => {
        const { sends } = replay(requests);
        for (const s of sends) {
          const inWindow = sends.filter((x) => x >= s && x < s + WINDOW_MS).length;
          expect(inWindow).toBeLessThanOrEqual(MAX_IN_WINDOW);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("refuses exactly when 5 unexpired tokens exist (matches the model)", () => {
    fc.assert(
      fc.property(timelineArb, (requests) => {
        const { decisions } = replay(requests);
        const modelSends: number[] = [];
        requests.forEach((t, i) => {
          const expected = modelAllows(modelSends, t);
          expect(decisions[i]).toBe(expected);
          if (expected) modelSends.push(t);
        });
      }),
      { numRuns: 300 },
    );
  });

  it("decides the same whatever order the stored tokens come in", () => {
    fc.assert(
      fc.property(timelineArb, fc.integer(), (requests, seed) => {
        const shuffle = (xs: Date[]) => {
          let s = seed | 0;
          const out = [...xs];
          for (let i = out.length - 1; i > 0; i--) {
            s = (Math.imul(s, 1103515245) + 12345) | 0;
            const j = Math.abs(s) % (i + 1);
            [out[i], out[j]] = [out[j]!, out[i]!];
          }
          return out.reverse();
        };
        expect(replay(requests, shuffle).decisions).toEqual(replay(requests).decisions);
      }),
      { numRuns: 200 },
    );
  });

  it("frees a slot at exactly 900 s and not 1 ms before", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 * WINDOW_MS }), (offset) => {
        const t0 = START + offset;
        const burst = [t0, t0, t0, t0, t0];
        expect(replay([...burst, t0 + WINDOW_MS - 1]).decisions.at(-1)).toBe(false);
        expect(replay([...burst, t0 + WINDOW_MS]).decisions.at(-1)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
