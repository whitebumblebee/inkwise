import { z } from "zod";
import { RuleId, type Rule } from "./schema.ts";

/**
 * rubric/rules.lock.json records every rule id ever committed (Requirement 9.7). It is a
 * committed file, not git history, so shallow CI clones can check it. Ids are only ever
 * added, or changed from active to retired; never removed or un-retired.
 */
export const RuleLock = z
  .object({
    format: z.literal(1),
    rules: z.record(
      RuleId,
      z.object({ status: z.enum(["active", "retired"]) }).strict(),
    ),
  })
  .strict();
export type RuleLock = z.infer<typeof RuleLock>;

/** The fields of a rule the lock cares about. */
export type LockedRule = Pick<Rule, "id"> & { retired?: boolean };

export const emptyLock = (): RuleLock => ({ format: 1, rules: {} });

/** Parses and validates the lock file text. Throws on malformed JSON or shape. */
export function parseLock(text: string): RuleLock {
  return RuleLock.parse(JSON.parse(text));
}

/** The lock as committed: keys sorted, two-space indent, trailing newline. */
export function serializeLock(lock: RuleLock): string {
  const rules = Object.fromEntries(
    Object.keys(lock.rules)
      .sort()
      .map((id) => [id, { status: lock.rules[id]!.status }]),
  );
  return JSON.stringify({ format: lock.format, rules }, null, 2) + "\n";
}

/**
 * Pure. Adds new ids as active, marks ids retired when the rule has `retired: true`, and
 * never removes or un-retires an id.
 */
export function updateLock(
  lock: RuleLock,
  rules: Iterable<LockedRule>,
): RuleLock {
  const next: RuleLock["rules"] = {};
  for (const [id, entry] of Object.entries(lock.rules)) {
    next[id] = { status: entry.status };
  }
  for (const rule of rules) {
    if (rule.retired) next[rule.id] = { status: "retired" };
    // Own-property check: ids like "constructor" also name Object.prototype members.
    else if (!Object.hasOwn(next, rule.id))
      next[rule.id] = { status: "active" };
  }
  const sorted = Object.fromEntries(
    Object.keys(next)
      .sort()
      .map((id) => [id, next[id]!]),
  );
  return { format: 1, rules: sorted };
}

/** Pure. Returns one message per problem, sorted by rule id; empty when the lock holds. */
export function checkLock(
  lock: RuleLock,
  rules: Iterable<LockedRule>,
): string[] {
  const current = new Map<string, LockedRule>();
  for (const rule of rules) current.set(rule.id, rule);
  const problems: Array<[string, string]> = [];
  for (const [id, entry] of Object.entries(lock.rules)) {
    const rule = current.get(id);
    if (!rule) {
      problems.push([
        id,
        `rule "${id}" was committed before and can't be removed; retire it with retired: true`,
      ]);
    } else if (entry.status === "retired" && !rule.retired) {
      problems.push([
        id,
        `rule "${id}" was retired and can't come back; add a new id`,
      ]);
    }
  }
  for (const id of current.keys()) {
    if (!Object.hasOwn(lock.rules, id)) {
      problems.push([id, `rule "${id}" is new; run pnpm rubric:lock`]);
    }
  }
  return problems
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, message]) => message);
}
