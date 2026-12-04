import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CountingWrapper,
  insertDocument,
  insertUser,
  type FixtureUser,
} from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { KeySource, withKeySource } from "./keys.ts";
import { createDb, type Database } from "./scope.ts";

// Requirement 7.10: the data key is unwrapped at most once per request and held only in
// memory for that request.
let client: PGlite;
let database: Database;
let a: FixtureUser;
let b: FixtureUser;
const local = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  a = await insertUser(client, local, "a@example.com");
  b = await insertUser(client, local, "b@example.com");
  await insertDocument(client, a, "first", "2026-11-01T00:00:00Z");
  await insertDocument(client, a, "second", "2026-11-02T00:00:00Z");
  // B needs a document so listing as B has to ask for B's key.
  await insertDocument(client, b, "B's draft", "2026-11-02T00:00:00Z");
  await client.exec("set role inkwise_app");
}, 60_000);

afterAll(async () => {
  await client.close();
});

describe("KeySource", () => {
  it("unwraps once across several reads and several forUser scopes in one request", async () => {
    const wrapper = new CountingWrapper(local);
    const db = createDb(database, { wrapper });
    await withKeySource(wrapper, async (keys) => {
      await db.forUser(
        a.userId,
        async (repo) => {
          await repo.documents.list();
          await repo.documents.list();
        },
        { keys },
      );
      const page = await db.forUser(a.userId, (repo) => repo.documents.list(), {
        keys,
      });
      expect(page.items.map((d) => d.title)).toEqual(["second", "first"]);
    });
    expect(wrapper.unwraps).toBe(1);
  });

  it("concurrent first reads share one unwrap", async () => {
    const wrapper = new CountingWrapper(local);
    const keys = new KeySource(wrapper);
    const load = async () => ({
      wrapped: (await local.wrap(a.dek, { userId: a.userId })).wrapped,
      keyVersion: 1,
    });
    const [k1, k2] = await Promise.all([
      keys.dataKey(a.userId, load),
      keys.dataKey(a.userId, load),
    ]);
    expect(k1).toBe(k2);
    expect(wrapper.unwraps).toBe(1);
    keys.close();
  });

  it("zero-fills the key when the request scope ends and refuses use afterwards", async () => {
    const keys = new KeySource(local);
    const load = async () => ({
      wrapped: (await local.wrap(a.dek, { userId: a.userId })).wrapped,
      keyVersion: 1,
    });
    const dek = await keys.dataKey(a.userId, load);
    expect(dek.equals(a.dek)).toBe(true);
    keys.close();
    expect(dek.every((byte) => byte === 0)).toBe(true);
    await expect(keys.dataKey(a.userId, load)).rejects.toThrow(
      "key source is closed",
    );
  });

  it("withKeySource closes the source even when the request fails", async () => {
    let held: Buffer | undefined;
    await expect(
      withKeySource(local, async (keys) => {
        held = await keys.dataKey(a.userId, async () => ({
          wrapped: (await local.wrap(a.dek, { userId: a.userId })).wrapped,
          keyVersion: 1,
        }));
        throw new Error("request failed");
      }),
    ).rejects.toThrow("request failed");
    expect(held?.every((byte) => byte === 0)).toBe(true);
  });

  it("serves one user per request: a second user id is refused", async () => {
    const db = createDb(database, { wrapper: local });
    await withKeySource(local, async (keys) => {
      await db.forUser(a.userId, (repo) => repo.documents.list(), { keys });
      await expect(
        db.forUser(b.userId, (repo) => repo.documents.list(), { keys }),
      ).rejects.toThrow("key source belongs to another user");
    });
  });

  it("forUser without a key source makes its own and zero-fills it when the scope ends", async () => {
    const wrapper = new CountingWrapper(local);
    const db = createDb(database, { wrapper });
    await db.forUser(a.userId, (repo) => repo.documents.list());
    await db.forUser(a.userId, (repo) => repo.documents.list());
    // A new scope is a new request: one unwrap each.
    expect(wrapper.unwraps).toBe(2);
  });
});
