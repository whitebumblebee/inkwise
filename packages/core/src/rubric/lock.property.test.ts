// Feature: 01-foundation, Property 14: The rule-id lock never loses an id
/**
 * **Validates: Requirements 9.7**
 *
 * For any sequence of rule-set edits (add, retire, delete, un-retire), applying
 * `updateLock` step by step keeps every id ever seen, never turns a retired id active, and
 * `checkLock` reports exactly the removed and revived ids (and nothing when edits only add
 * or retire). The committed text round-trips and is stable whatever the key order.
 *
 * Inputs are generated only; the real rubric/rules.yaml and rules.lock.json are not read.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  checkLock,
  emptyLock,
  parseLock,
  serializeLock,
  updateLock,
  type LockedRule,
  type RuleLock,
} from "./lock.ts";

const RUNS = { numRuns: 200 };

// A small pool so edits collide on the same ids. "constructor" is a valid kebab-case id
// that also names an Object.prototype member, so plain-object lookups must not see it.
const POOL = [
  "name-the-thing",
  "say-it-once",
  "article-a-an",
  "tense-agreement",
  "plain-words",
  "x1",
  "constructor",
  "valueof",
];
const ruleId = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...POOL) },
  { weight: 1, arbitrary: fc.stringMatching(/^[a-z][a-z0-9]{0,6}(-[a-z0-9]{1,5}){0,2}$/) },
);

type Op = { kind: "add" | "retire" | "delete" | "revive"; id: string };
const op: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom("add", "retire", "delete", "revive"),
  id: ruleId,
});
const ILLEGAL = new Set<Op["kind"]>(["delete", "revive"]);

/** The rules file: id -> retired flag. Insertion order is the file order. */
type Rules = Map<string, boolean>;

function apply(rules: Rules, { kind, id }: Op): Rules {
  const next = new Map(rules);
  if (kind === "add" && !next.has(id)) next.set(id, false);
  if (kind === "retire") next.set(id, true);
  if (kind === "delete") next.delete(id);
  if (kind === "revive" && next.has(id)) next.set(id, false);
  return next;
}

const asList = (rules: Rules): LockedRule[] =>
  [...rules].map(([id, retired]) => (retired ? { id, retired } : { id }));

const removedMsg = (id: string) =>
  `rule "${id}" was committed before and can't be removed; retire it with retired: true`;
const revivedMsg = (id: string) =>
  `rule "${id}" was retired and can't come back; add a new id`;
const newMsg = (id: string) => `rule "${id}" is new; run pnpm rubric:lock`;

/** Independent oracle for checkLock: one message per id, sorted by id. */
function expectedProblems(
  seen: ReadonlySet<string>,
  retired: ReadonlySet<string>,
  rules: Rules,
): string[] {
  const ids = new Set([...seen, ...rules.keys()]);
  const out: string[] = [];
  for (const id of [...ids].sort()) {
    if (!seen.has(id)) out.push(newMsg(id));
    else if (!rules.has(id)) out.push(removedMsg(id));
    else if (retired.has(id) && !rules.get(id)) out.push(revivedMsg(id));
  }
  return out;
}

const ownKeys = (lock: RuleLock) => Object.keys(lock.rules);

describe("Property 14: The rule-id lock never loses an id", () => {
  it("keeps every id, never un-retires, and checkLock reports exactly the violations", () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), (ops) => {
        let rules: Rules = new Map();
        let lock = emptyLock();
        const seen = new Set<string>();
        const retired = new Set<string>();
        let legalSoFar = true;

        for (const edit of ops) {
          rules = apply(rules, edit);
          if (ILLEGAL.has(edit.kind)) legalSoFar = false;

          // Before the update, checkLock also flags ids the lock hasn't seen.
          expect(checkLock(lock, asList(rules))).toEqual(
            expectedProblems(seen, retired, rules),
          );

          const before = structuredClone(lock);
          const updated = updateLock(lock, asList(rules));
          expect(lock).toEqual(before); // pure: input not mutated

          for (const [id, isRetired] of rules) {
            seen.add(id);
            if (isRetired) retired.add(id);
          }

          // Every id ever seen stays; nothing else appears; keys are sorted.
          expect(ownKeys(updated)).toEqual([...seen].sort());
          for (const id of seen) {
            expect(Object.hasOwn(updated.rules, id)).toBe(true);
            expect(updated.rules[id]!.status).toBe(
              retired.has(id) ? "retired" : "active",
            );
          }
          // A retired id never becomes active again.
          for (const [id, entry] of Object.entries(lock.rules)) {
            if (entry.status === "retired") {
              expect(updated.rules[id]!.status).toBe("retired");
            }
          }

          const problems = checkLock(updated, asList(rules));
          expect(problems).toEqual(expectedProblems(seen, retired, rules));
          if (legalSoFar) expect(problems).toEqual([]);

          lock = updated;
        }
      }),
      RUNS,
    );
  });

  it("is idempotent: updating twice with the same rules changes nothing", () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
        const rules = asList(ops.reduce(apply, new Map() as Rules));
        const once = updateLock(emptyLock(), rules);
        expect(serializeLock(updateLock(once, rules))).toBe(serializeLock(once));
      }),
      RUNS,
    );
  });

  const lockArb: fc.Arbitrary<RuleLock> = fc
    .uniqueArray(
      fc.tuple(ruleId, fc.constantFrom("active" as const, "retired" as const)),
      { selector: ([id]) => id, maxLength: 20 },
    )
    .map((entries) => {
      const rules: RuleLock["rules"] = {};
      for (const [id, status] of entries) {
        Object.defineProperty(rules, id, {
          value: { status },
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return { format: 1, rules };
    });

  it("round-trips through serializeLock and parseLock, stable under key order", () => {
    fc.assert(
      fc.property(lockArb, fc.integer(), (lock, seed) => {
        const text = serializeLock(lock);
        const parsed = parseLock(text);
        expect(parsed).toEqual(lock);
        expect(ownKeys(parsed).sort()).toEqual(ownKeys(lock).sort());
        expect(serializeLock(parsed)).toBe(text);
        expect(text.endsWith("\n")).toBe(true);

        // The same entries in another order serialise to the same bytes.
        const shuffled = [...Object.entries(lock.rules)].sort(
          () => (seed = (seed * 1103515245 + 12345) | 0) & 1 ? 1 : -1,
        );
        const reordered: RuleLock = { format: 1, rules: {} };
        for (const [id, entry] of shuffled) {
          Object.defineProperty(reordered.rules, id, {
            value: entry,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        expect(serializeLock(reordered)).toBe(text);
      }),
      RUNS,
    );
  });
});
