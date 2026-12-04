import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertDocument, insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 6.1, 6.7, 6.10, 7.3. Queries run as inkwise_app (SET ROLE), so RLS applies.
let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
let bDocId: string;
let aDeletedId: string;
const wrapper = new LocalKeyWrapper(newDataKey());
const A_DOCS = 120;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  // Groups of four documents share an updated_at; neighbouring groups differ by one
  // microsecond, finer than a JS Date, so the cursor must keep Postgres precision.
  for (let i = 0; i < A_DOCS; i++) {
    const micros = String(Math.floor(i / 4)).padStart(6, "0");
    await insertDocument(client, a, `A doc ${i}`, `2026-11-01T00:00:00.${micros}Z`);
  }
  aDeletedId = await insertDocument(client, a, "A deleted", "2026-11-02T00:00:00Z", { deleted: true });
  for (let i = 0; i < 3; i++) {
    bDocId = await insertDocument(client, b, `B doc ${i}`, `2026-11-03T00:00:0${i}Z`);
  }
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** A's live documents in the expected order, read as the owner (no RLS) for comparison. */
async function expectedOrder(): Promise<string[]> {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ id: string }>(
      `select id from document where user_id = $1 and deleted_at is null
        order by updated_at desc, id desc`,
      [a.userId],
    );
    return rows.map((r) => r.id);
  } finally {
    await client.exec("set role inkwise_app");
  }
}

describe("documents.list", () => {
  it("pages A's documents 50 at a time, ordered (updated_at desc, id desc), with no gaps or repeats", async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await db.forUser(a.userId, (repo) => repo.documents.list({ cursor }));
      sizes.push(page.items.length);
      seen.push(...page.items.map((d) => d.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(await expectedOrder());
  });

  it("decrypts titles and returns only A's rows, never deleted ones", async () => {
    const page = await db.forUser(a.userId, (repo) => repo.documents.list());
    expect(page.items[0]?.title).toMatch(/^A doc \d+$/);
    expect(page.items.every((d) => d.title.startsWith("A doc"))).toBe(true);
    expect(page.items.map((d) => d.id)).not.toContain(aDeletedId);
    expect(page.items[0]).toMatchObject({ genre: "blog", wordCount: 10 });
    expect(page.items[0]?.updatedAt).toBeInstanceOf(Date);
  });

  it("never returns more than 50, whatever limit is asked for", async () => {
    const page = await db.forUser(a.userId, (repo) => repo.documents.list({ limit: 500 }));
    expect(page.items).toHaveLength(50);
    const small = await db.forUser(a.userId, (repo) => repo.documents.list({ limit: 7 }));
    expect(small.items).toHaveLength(7);
  });

  it("treats a bad cursor as the first page", async () => {
    const first = await db.forUser(a.userId, (repo) => repo.documents.list());
    const bad = await db.forUser(a.userId, (repo) => repo.documents.list({ cursor: "garbage!" }));
    expect(bad.items.map((d) => d.id)).toEqual(first.items.map((d) => d.id));
  });

  it("an empty account gets an empty page and no cursor", async () => {
    await client.exec("reset role");
    const empty = await insertUser(client, wrapper, "empty@example.com");
    await client.exec("set role inkwise_app");
    const page = await db.forUser(empty.userId, (repo) => repo.documents.list());
    expect(page).toEqual({ items: [], nextCursor: null });
  });
});

describe("documents.get", () => {
  it("returns A's own document with its decrypted title", async () => {
    const [first] = (await db.forUser(a.userId, (repo) => repo.documents.list({ limit: 1 }))).items;
    const doc = await db.forUser(a.userId, (repo) => repo.documents.get(first!.id));
    expect(doc?.id).toBe(first!.id);
    expect(doc?.title).toBe(first!.title);
  });

  it("returns null for another user's id, the same as for an id that does not exist", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.documents.get(bDocId))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.documents.get(uuidv7()))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.documents.get("not-a-uuid"))).toBeNull();
    // B still sees it, so the null above is isolation, not a broken fixture.
    expect((await db.forUser(b.userId, (repo) => repo.documents.get(bDocId)))?.title).toBe("B doc 2");
  });
});
