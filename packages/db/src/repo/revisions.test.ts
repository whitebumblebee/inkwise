import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertDocument, insertRevision, insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 6.1, 6.7, 7.3. Queries run as inkwise_app (SET ROLE), so RLS applies.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
let aDoc: string;
let aEmptyDoc: string;
let bDoc: string;
let aLatest: string;
const wrapper = new LocalKeyWrapper(newDataKey());
const STATE_3 = Uint8Array.from([1, 2, 3, 0, 255]);

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  aDoc = await insertDocument(client, a, "A doc", "2026-11-01T00:00:00Z");
  aEmptyDoc = await insertDocument(client, a, "A empty", "2026-11-01T00:00:00Z");
  bDoc = await insertDocument(client, b, "B doc", "2026-11-01T00:00:00Z");
  // Inserted out of order: latest is by number, not by insertion.
  await insertRevision(client, a, aDoc, 1, Uint8Array.from([1]));
  aLatest = await insertRevision(client, a, aDoc, 3, STATE_3, { name: "Before the rewrite" });
  await insertRevision(client, a, aDoc, 2, Uint8Array.from([2]));
  await insertRevision(client, b, bDoc, 9, Uint8Array.from([9]));
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("revisions.latest", () => {
  it("returns the highest-numbered revision with its name and Yjs state decrypted", async () => {
    const rev = await db.forUser(a.userId, (repo) => repo.revisions.latest(aDoc));
    expect(rev).toMatchObject({ id: aLatest, documentId: aDoc, number: 3, kind: "named", name: "Before the rewrite" });
    expect(Buffer.isBuffer(rev?.state)).toBe(true);
    expect([...rev!.state]).toEqual([...STATE_3]);
  });

  it("returns null for a document with no revisions", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.revisions.latest(aEmptyDoc))).toBeNull();
  });

  it("returns null for another user's document, the same as for a missing or malformed id", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.revisions.latest(bDoc))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.revisions.latest(uuidv7()))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.revisions.latest("nope"))).toBeNull();
    expect((await db.forUser(b.userId, (repo) => repo.revisions.latest(bDoc)))?.number).toBe(9);
  });
});
