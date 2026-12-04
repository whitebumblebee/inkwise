import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { INITIAL_HELP_STATE, type HelpState } from "@inkwise/core/help";
import { uuidv7 } from "@inkwise/core/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { RepoWriteError } from "./errors.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 5.7, 6.1, 6.10. Queries run as inkwise_app (SET ROLE), so RLS applies.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
const wrapper = new LocalKeyWrapper(newDataKey());
const A_STATES = 120;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  // Groups of four share updated_at; neighbouring groups differ by one microsecond.
  for (let i = 0; i < A_STATES; i++) {
    const micros = String(Math.floor(i / 4)).padStart(6, "0");
    await client.query(
      `insert into skill_state (id, user_id, workspace_id, rule_id, genre, level, state, updated_at)
       values ($1, $2, $3, $4, 'blog', '2', $5, $6::timestamptz)`,
      [uuidv7(), a.userId, a.workspaceId, `rule-${i}`, JSON.stringify({ ...INITIAL_HELP_STATE, level: 2 }),
        `2026-11-01T00:00:00.${micros}Z`],
    );
  }
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

async function rawCount(userId: string, ruleId: string): Promise<number> {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from skill_state where user_id = $1 and rule_id = $2`,
      [userId, ruleId],
    );
    return rows[0]!.n;
  } finally {
    await client.exec("set role inkwise_app");
  }
}

/** A's rule ids in the expected order, read as the owner (no RLS) for comparison. */
async function expectedOrder(): Promise<string[]> {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ rule_id: string }>(
      `select rule_id from skill_state where user_id = $1 order by updated_at desc, id desc`,
      [a.userId],
    );
    return rows.map((r) => r.rule_id);
  } finally {
    await client.exec("set role inkwise_app");
  }
}

describe("skillStates.list", () => {
  it("pages 50 at a time, ordered (updated_at desc, id desc), with no gaps or repeats", async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await db.forUser(a.userId, (repo) => repo.skillStates.list({ cursor }));
      sizes.push(page.items.length);
      seen.push(...page.items.map((s) => s.ruleId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(A_STATES);
    expect(seen).toEqual(await expectedOrder());
  });

  it("maps the level and state, and B sees none of A's states", async () => {
    const page = await db.forUser(a.userId, (repo) => repo.skillStates.list({ limit: 1 }));
    expect(page.items[0]).toMatchObject({ ruleId: (await expectedOrder())[0], genre: "blog", level: 2 });
    expect(page.items[0]?.state).toEqual({ ...INITIAL_HELP_STATE, level: 2 });
    expect(await db.forUser(b.userId, (repo) => repo.skillStates.list())).toEqual({ items: [], nextCursor: null });
  });
});

describe("skillStates.upsert", () => {
  const state: HelpState = { level: 3, credit: 1.2, fixDays: [20400, 20401], repeats: [], selfFixes: 2 };

  it("inserts one row per (user, rule, genre) and replaces it on the next upsert", async () => {
    const first = await db.forUser(b.userId, (repo) =>
      repo.skillStates.upsert({ ruleId: "say-it-once", genre: "email", state: INITIAL_HELP_STATE }),
    );
    expect(first).toMatchObject({ ruleId: "say-it-once", genre: "email", level: 1, state: INITIAL_HELP_STATE });
    const second = await db.forUser(b.userId, (repo) =>
      repo.skillStates.upsert({ ruleId: "say-it-once", genre: "email", state }),
    );
    expect(second).toMatchObject({ id: first.id, level: 3, state });
    expect(second.updatedAt.getTime()).toBeGreaterThanOrEqual(first.updatedAt.getTime());
    // Another genre is another row.
    await db.forUser(b.userId, (repo) => repo.skillStates.upsert({ ruleId: "say-it-once", genre: "blog", state }));
    expect(await rawCount(b.userId, "say-it-once")).toBe(2);
    // A's upsert of the same rule is A's own row and leaves B's untouched.
    await db.forUser(a.userId, (repo) => repo.skillStates.upsert({ ruleId: "say-it-once", genre: "email", state: INITIAL_HELP_STATE }));
    expect(await rawCount(a.userId, "say-it-once")).toBe(1);
    const bEmail = (await db.forUser(b.userId, (repo) => repo.skillStates.list())).items.find((s) => s.genre === "email");
    expect(bEmail).toMatchObject({ id: first.id, level: 3 });
  });

  it("refuses a state that isn't exactly the HelpState counters, without echoing it", async () => {
    const secret = "the writer's sentence";
    const bad = { ...state, note: secret } as unknown as HelpState;
    const err = await db
      .forUser(b.userId, (repo) => repo.skillStates.upsert({ ruleId: "say-it-once", genre: "email", state: bad }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoWriteError);
    expect((err as Error).message).toBe("skillStates.upsert failed: invalid state");
    expect((err as Error).message).not.toContain(secret);
    const badRule = await db
      .forUser(b.userId, (repo) => repo.skillStates.upsert({ ruleId: secret, genre: "email", state }))
      .catch((e: unknown) => e);
    expect((badRule as Error).message).toBe("skillStates.upsert failed: invalid ruleId");
  });
});
