import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import type { HelpState, Level } from "@inkwise/core/help";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skillState } from "../schema/index.ts";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Feature: 01-foundation, Property 22: writer_profile versions increase and never change
// **Validates: Requirements 5.6, 5.7**
//
// Each run gets two fresh users and replays a random interleaving of steps. A step is one
// db.forUser scope (one transaction) for one user, holding 1-3 operations: a profile insert
// or a skill_state upsert. The code under test runs as inkwise_app (SET ROLE), so RLS and
// grants apply; the checks read the raw rows as the owner.

const PROPERTY = "Feature: 01-foundation, Property 22: writer_profile versions increase and never change";

type Genre = (typeof skillState.genre.enumValues)[number];

type Op =
  | { kind: "profile"; traits: string; summary: string | null }
  | { kind: "skill"; ruleId: string; genre: Genre; state: HelpState };

interface Step {
  user: 0 | 1;
  ops: Op[];
}

const levelArb: fc.Arbitrary<Level> = fc.constantFrom<Level>(1, 2, 3, "mastered");
const helpStateArb: fc.Arbitrary<HelpState> = fc.record({
  level: levelArb,
  // Quarters keep the credit fractional without -0 or precision noise.
  credit: fc.integer({ min: 0, max: 400 }).map((n) => n / 4),
  fixDays: fc.array(fc.integer({ min: 20_000, max: 21_000 }), { maxLength: 4 }),
  repeats: fc.array(fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }), { maxLength: 3 }),
  selfFixes: fc.nat({ max: 50 }),
});

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant("profile" as const),
    traits: fc.json({ maxDepth: 2 }),
    summary: fc.option(fc.string({ maxLength: 40 }), { nil: null }),
  }),
  fc.record({
    kind: fc.constant("skill" as const),
    // A small pool, so the same (rule, genre) is upserted many times.
    ruleId: fc.constantFrom("say-it-once", "be-specific", "article-use"),
    genre: fc.constantFrom<Genre>(...skillState.genre.enumValues.slice(0, 3)),
    state: helpStateArb,
  }),
);

const stepsArb: fc.Arbitrary<Step[]> = fc.array(
  fc.record({ user: fc.constantFrom<0 | 1>(0, 1), ops: fc.array(opArb, { minLength: 1, maxLength: 3 }) }),
  { minLength: 1, maxLength: 12 },
);

let client: PGlite;
let db: Db;
const wrapper = new LocalKeyWrapper(newDataKey());
let userSeq = 0;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** Runs `fn` as the owner (RLS off), then switches back to inkwise_app. */
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await client.exec("reset role");
  try {
    return await fn();
  } finally {
    await client.exec("set role inkwise_app");
  }
}

/** Every column of every writer_profile row of `userId`, as JSON (bytea as hex), in version order. */
async function profileRows(userId: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await client.query<{ r: Record<string, unknown> }>(
    `select to_jsonb(w) as r from writer_profile w where user_id = $1 order by version`,
    [userId],
  );
  return rows.map((x) => x.r);
}

async function skillRows(userId: string) {
  const { rows } = await client.query<{ rule_id: string; genre: Genre; level: string; state: HelpState; workspace_id: string }>(
    `select rule_id, genre, level::text as level, state, workspace_id from skill_state where user_id = $1`,
    [userId],
  );
  return rows;
}

async function freshUser(): Promise<FixtureUser> {
  userSeq += 1;
  return asOwner(() => insertUser(client, wrapper, `p22-${userSeq}@example.com`));
}

describe(PROPERTY, () => {
  it("versions are 1..n per user, earlier rows never change, and skill_state keeps one row per (rule, genre) with the last write", async () => {
    await client.exec("set role inkwise_app");
    await fc.assert(
      fc.asyncProperty(stepsArb, async (steps) => {
        const users = [await freshUser(), await freshUser()] as const;
        const profiles: Array<Array<{ traits: string; summary: string | null }>> = [[], []];
        const skills: Array<Map<string, { ruleId: string; genre: Genre; state: HelpState }>> = [new Map(), new Map()];
        const snapshots: Array<Array<Record<string, unknown>>> = [[], []];

        for (const step of steps) {
          const u = users[step.user];
          const returned = await db.forUser(u.userId, async (repo) => {
            const out: number[] = [];
            for (const op of step.ops) {
              if (op.kind === "profile") {
                const r = await repo.profiles.insert({ traits: op.traits, summary: op.summary });
                out.push(r.version);
              } else {
                const r = await repo.skillStates.upsert({ ruleId: op.ruleId, genre: op.genre, state: op.state });
                expect(r.state).toEqual(op.state);
              }
            }
            return out;
          });

          // Each insert returned the next version for this user.
          const before = profiles[step.user]!.length;
          for (const op of step.ops) {
            if (op.kind === "profile") profiles[step.user]!.push({ traits: op.traits, summary: op.summary });
            else skills[step.user]!.set(`${op.ruleId}|${op.genre}`, op);
          }
          expect(returned).toEqual(
            Array.from({ length: profiles[step.user]!.length - before }, (_, i) => before + i + 1),
          );

          // Rows that existed before this step are byte-identical; both users are checked so
          // one user's step can't disturb the other's rows.
          for (const i of [0, 1] as const) {
            const rows = await asOwner(() => profileRows(users[i].userId));
            expect(rows.slice(0, snapshots[i]!.length)).toEqual(snapshots[i]);
            snapshots[i] = rows;
          }
        }

        for (const i of [0, 1] as const) {
          const u = users[i];
          const rows = snapshots[i]!;
          // Versions are exactly 1..n, in insert order, all in the personal workspace.
          expect(rows.map((r) => r.version)).toEqual(profiles[i]!.map((_, k) => k + 1));
          expect(rows.every((r) => r.user_id === u.userId && r.workspace_id === u.workspaceId)).toBe(true);
          const last = profiles[i]!.at(-1);
          const latest = await db.forUser(u.userId, (repo) => repo.profiles.latest());
          if (last) expect(latest).toMatchObject({ version: profiles[i]!.length, traits: last.traits, summary: last.summary });
          else expect(latest).toBeNull();

          // One row per (rule, genre); the stored state and level are the last write.
          const stored = await asOwner(() => skillRows(u.userId));
          const keys = stored.map((r) => `${r.rule_id}|${r.genre}`);
          expect(new Set(keys).size).toBe(keys.length);
          expect(keys.sort()).toEqual([...skills[i]!.keys()].sort());
          for (const r of stored) {
            const want = skills[i]!.get(`${r.rule_id}|${r.genre}`)!;
            expect(r.workspace_id).toBe(u.workspaceId);
            expect(r.state).toEqual(want.state);
            expect(r.level).toBe(String(want.state.level));
          }
          // The repository agrees, as inkwise_app.
          const listed = await db.forUser(u.userId, (repo) => repo.skillStates.list({ limit: 50 }));
          expect(listed.items.map((s) => `${s.ruleId}|${s.genre}`).sort()).toEqual([...skills[i]!.keys()].sort());
        }
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
