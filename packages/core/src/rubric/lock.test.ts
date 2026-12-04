import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRubric } from "./load.ts";
import {
  checkLock,
  emptyLock,
  parseLock,
  serializeLock,
  updateLock,
  type RuleLock,
} from "./lock.ts";

const repoRubric = resolve(import.meta.dirname, "../../../../rubric");

const lockOf = (rules: Record<string, "active" | "retired">): RuleLock => ({
  format: 1,
  rules: Object.fromEntries(
    Object.entries(rules).map(([id, status]) => [id, { status }]),
  ),
});

describe("checkLock", () => {
  it("passes when the lock and the rules agree", () => {
    const lock = lockOf({ a: "active", b: "retired" });
    expect(
      checkLock(lock, [{ id: "a" }, { id: "b", retired: true }]),
    ).toEqual([]);
  });

  it("refuses an id that was committed before and is now missing", () => {
    expect(checkLock(lockOf({ a: "active", gone: "active" }), [{ id: "a" }])).toEqual([
      `rule "gone" was committed before and can't be removed; retire it with retired: true`,
    ]);
  });

  it("refuses a removed id even when the lock already marks it retired", () => {
    expect(checkLock(lockOf({ a: "active", old: "retired" }), [{ id: "a" }])).toEqual([
      `rule "old" was committed before and can't be removed; retire it with retired: true`,
    ]);
  });

  it("reports a rule that is missing from the lock", () => {
    expect(checkLock(lockOf({ a: "active" }), [{ id: "a" }, { id: "fresh" }])).toEqual([
      `rule "fresh" is new; run pnpm rubric:lock`,
    ]);
  });

  it("refuses a retired rule that comes back", () => {
    expect(checkLock(lockOf({ back: "retired" }), [{ id: "back" }])).toEqual([
      `rule "back" was retired and can't come back; add a new id`,
    ]);
  });

  it("reports every problem, sorted by id", () => {
    const lock = lockOf({ z: "active", r: "retired" });
    expect(checkLock(lock, [{ id: "r" }, { id: "n" }])).toEqual([
      `rule "n" is new; run pnpm rubric:lock`,
      `rule "r" was retired and can't come back; add a new id`,
      `rule "z" was committed before and can't be removed; retire it with retired: true`,
    ]);
  });
});

describe("updateLock", () => {
  it("adds new ids as active and marks retired rules retired", () => {
    const next = updateLock(lockOf({ a: "active", b: "active" }), [
      { id: "a" },
      { id: "b", retired: true },
      { id: "c" },
    ]);
    expect(next).toEqual(lockOf({ a: "active", b: "retired", c: "active" }));
  });

  it("never removes an id and never un-retires one", () => {
    const before = lockOf({ gone: "active", old: "retired" });
    const next = updateLock(before, [{ id: "old" }]);
    expect(next.rules).toEqual({
      gone: { status: "active" },
      old: { status: "retired" },
    });
    // The pure function leaves its input alone.
    expect(before).toEqual(lockOf({ gone: "active", old: "retired" }));
  });

  it("produces a lock that checkLock accepts for the same rules", () => {
    const rules = [{ id: "b" }, { id: "a", retired: true }];
    expect(checkLock(updateLock(emptyLock(), rules), rules)).toEqual([]);
  });

  it("serializes with sorted keys and round-trips through parseLock", () => {
    const text = serializeLock(updateLock(emptyLock(), [{ id: "zeta" }, { id: "alpha" }]));
    expect(text).toBe(
      `{\n  "format": 1,\n  "rules": {\n    "alpha": {\n      "status": "active"\n    },\n    "zeta": {\n      "status": "active"\n    }\n  }\n}\n`,
    );
    expect(parseLock(text)).toEqual(lockOf({ alpha: "active", zeta: "active" }));
  });

  it("parseLock rejects an unknown status or format", () => {
    expect(() => parseLock(`{"format":1,"rules":{"a":{"status":"gone"}}}`)).toThrow();
    expect(() => parseLock(`{"format":2,"rules":{}}`)).toThrow();
  });
});

describe("rubric/rules.lock.json (the real files)", () => {
  it("records every rule in rubric/rules.yaml and loses none", () => {
    const lock = parseLock(readFileSync(join(repoRubric, "rules.lock.json"), "utf8"));
    const rubric = loadRubric(repoRubric);
    expect(checkLock(lock, rubric.rules.values())).toEqual([]);
  });
});
