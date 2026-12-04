import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertBook, insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 6.1, 6.7. Queries run as inkwise_app (SET ROLE), so RLS applies.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
let aBook: string;
let bBook: string;
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  aBook = await insertBook(client, a, "A's novel");
  bBook = await insertBook(client, b, "B's novel");
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("books.get", () => {
  it("returns the user's own book with its title decrypted", async () => {
    const book = await db.forUser(a.userId, (repo) => repo.books.get(aBook));
    expect(book).toMatchObject({ id: aBook, title: "A's novel", genre: "novel_chapter" });
    expect(book?.createdAt).toBeInstanceOf(Date);
  });

  it("returns null for another user's id, the same as for a missing or malformed id", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.books.get(bBook))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.books.get(uuidv7()))).toBeNull();
    expect(await db.forUser(a.userId, (repo) => repo.books.get("not-a-uuid"))).toBeNull();
    // B still sees it, so the null above is isolation, not a broken fixture.
    expect((await db.forUser(b.userId, (repo) => repo.books.get(bBook)))?.title).toBe("B's novel");
  });
});
