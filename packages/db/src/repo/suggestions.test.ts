import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  insertDocument,
  insertRevision,
  insertSuggestion,
  insertUser,
  type FixtureUser,
} from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 5.4, 6.1, 6.7, 6.10, 7.3. Queries run as inkwise_app (SET ROLE), so RLS applies.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
let aRev: string;
let aOtherRev: string;
let bRev: string;
let bSuggestion: string;
const wrapper = new LocalKeyWrapper(newDataKey());
const A_SUGGESTIONS = 120;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  const aDoc = await insertDocument(client, a, "A doc", "2026-11-01T00:00:00Z");
  aRev = await insertRevision(client, a, aDoc, 1, Uint8Array.from([1]));
  aOtherRev = await insertRevision(client, a, aDoc, 2, Uint8Array.from([2]));
  // Groups of four share created_at; neighbouring groups differ by one microsecond.
  for (let i = 0; i < A_SUGGESTIONS; i++) {
    const micros = String(Math.floor(i / 4)).padStart(6, "0");
    await insertSuggestion(client, a, aDoc, aRev, `A${i}`, `2026-11-01T00:00:00.${micros}Z`);
  }
  await insertSuggestion(client, a, aDoc, aOtherRev, "A-other", "2026-11-05T00:00:00Z");
  const bDoc = await insertDocument(client, b, "B doc", "2026-11-01T00:00:00Z");
  bRev = await insertRevision(client, b, bDoc, 1, Uint8Array.from([1]));
  bSuggestion = await insertSuggestion(client, b, bDoc, bRev, "B0", "2026-11-03T00:00:00Z");
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

async function expectedOrder(revisionId: string): Promise<string[]> {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ id: string }>(
      `select id from suggestion where user_id = $1 and revision_id = $2 order by created_at desc, id desc`,
      [a.userId, revisionId],
    );
    return rows.map((r) => r.id);
  } finally {
    await client.exec("set role inkwise_app");
  }
}

describe("suggestions.listForRevision", () => {
  it("pages one revision's suggestions 50 at a time, ordered (created_at desc, id desc), with no gaps or repeats", async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision(aRev, { cursor }));
      sizes.push(page.items.length);
      seen.push(...page.items.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(await expectedOrder(aRev));
  });

  it("never returns more than 50 and only the asked revision's suggestions", async () => {
    const page = await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision(aRev, { limit: 500 }));
    expect(page.items).toHaveLength(50);
    expect(page.items.every((s) => s.revisionId === aRev)).toBe(true);
    const other = await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision(aOtherRev));
    expect(other.items.map((s) => s.quote)).toEqual(["A-other quote"]);
    expect(other.nextCursor).toBeNull();
  });

  it("gives an empty page for another user's revision or a malformed id", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision(bRev))).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision("x"))).toEqual({
      items: [],
      nextCursor: null,
    });
    const theirs = await db.forUser(b.userId, (repo) => repo.suggestions.listForRevision(bRev));
    expect(theirs.items.map((s) => s.id)).toEqual([bSuggestion]);
  });
});

describe("suggestions.get", () => {
  it("returns the user's suggestion with every Writer_Text field decrypted", async () => {
    const [first] = (await db.forUser(a.userId, (repo) => repo.suggestions.listForRevision(aOtherRev))).items;
    const s = await db.forUser(a.userId, (repo) => repo.suggestions.get(first!.id));
    expect(s).toMatchObject({
      id: first!.id,
      revisionId: aOtherRev,
      quote: "A-other quote",
      whatIsWrong: "A-other wrong",
      pointer: "A-other pointer",
      rewrite: "A-other rewrite",
      evidence: null,
      ruleId: "say-it-once",
      category: "repetition",
      status: "open",
      helpLevel: "1",
      model: "gemini-4-neon",
    });
    expect(s).not.toHaveProperty("quoteEnc");
  });

  it("returns null for another user's id, the same as for a missing or malformed id", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.suggestions.get(bSuggestion))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.suggestions.get(uuidv7()))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.suggestions.get("x"))).toBeNull();
    expect((await db.forUser(b.userId, (repo) => repo.suggestions.get(bSuggestion)))?.quote).toBe("B0 quote");
  });
});
