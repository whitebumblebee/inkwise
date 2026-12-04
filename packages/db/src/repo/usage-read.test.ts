import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUsageEvent, insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 6.9, 6.10. Queries run as inkwise_app (SET ROLE), so RLS applies.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
const aEvents: string[] = [];
const nullEvents: string[] = [];
const wrapper = new LocalKeyWrapper(newDataKey());
const A_EVENTS = 120;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  for (let i = 0; i < A_EVENTS; i++) {
    const micros = String(Math.floor(i / 4)).padStart(6, "0");
    aEvents.push(await insertUsageEvent(client, a.userId, `2026-11-01T00:00:00.${micros}Z`));
  }
  await insertUsageEvent(client, b.userId, "2026-11-02T00:00:00Z");
  // System and eval calls, and rows unlinked from deleted accounts: newer than all of A's.
  for (let i = 0; i < 5; i++) nullEvents.push(await insertUsageEvent(client, null, "2026-11-03T00:00:00Z"));
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** A's event ids in the expected order, read as the owner (no RLS) for comparison. */
async function expectedOrder(): Promise<string[]> {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ id: string }>(
      `select id from usage_event where user_id = $1 order by created_at desc, id desc`,
      [a.userId],
    );
    return rows.map((r) => r.id);
  } finally {
    await client.exec("set role inkwise_app");
  }
}

describe("usage.list", () => {
  it("pages the user's own events 50 at a time, newest first, never a null-user or another user's row", async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await db.forUser(a.userId, (repo) => repo.usage.list({ cursor }));
      sizes.push(page.items.length);
      seen.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([50, 50, 20]);
    expect([...seen].sort()).toEqual([...aEvents].sort());
    expect(seen).toEqual(await expectedOrder());
    expect(seen.filter((id) => nullEvents.includes(id))).toEqual([]);
  });

  it("returns the metering fields and no user_id", async () => {
    const [first] = (await db.forUser(a.userId, (repo) => repo.usage.list({ limit: 1 }))).items;
    expect(first).toMatchObject({ route: "grammar", model: "gemini-4-neon", costMicros: 42, status: "ok" });
    expect(first).not.toHaveProperty("userId");
  });

  it("a user with no events gets an empty page", async () => {
    await client.exec("reset role");
    const empty = await insertUser(client, wrapper, "empty@example.com");
    await client.exec("set role inkwise_app");
    expect(await db.forUser(empty.userId, (repo) => repo.usage.list())).toEqual({ items: [], nextCursor: null });
    expect((await db.forUser(b.userId, (repo) => repo.usage.list())).items).toHaveLength(1);
  });
});
