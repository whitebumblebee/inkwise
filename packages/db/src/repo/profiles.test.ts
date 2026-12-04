import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { RepoWriteError } from "./errors.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 5.6, 6.1, 7.3. Queries run as inkwise_app (SET ROLE), so RLS and grants apply.

let client: PGlite;
let db: Db;
let a: FixtureUser;
let b: FixtureUser;
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  a = await insertUser(client, wrapper, "a@example.com");
  b = await insertUser(client, wrapper, "b@example.com");
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** Every writer_profile row of `userId`, read as the owner, in version order. */
async function rawRows(userId: string) {
  await client.exec("reset role");
  try {
    const { rows } = await client.query<{ id: string; version: number; traits_enc: Uint8Array }>(
      `select id, version, traits_enc from writer_profile where user_id = $1 order by version`,
      [userId],
    );
    return rows.map((r) => ({ ...r, traits_enc: Buffer.from(r.traits_enc).toString("hex") }));
  } finally {
    await client.exec("set role inkwise_app");
  }
}

describe("profiles", () => {
  it("latest is null before the first profile", async () => {
    expect(await db.forUser(a.userId, (repo) => repo.profiles.latest())).toBeNull();
  });

  it("insert adds versions 1, 2, 3 and leaves earlier rows unchanged; latest decrypts the newest", async () => {
    const v1 = await db.forUser(a.userId, (repo) => repo.profiles.insert({ traits: '{"t":1}' }));
    const after1 = await rawRows(a.userId);
    const v2 = await db.forUser(a.userId, (repo) => repo.profiles.insert({ traits: '{"t":2}', summary: "Short and plain." }));
    // Two inserts in one scope (one transaction) still number correctly.
    const v3 = await db.forUser(a.userId, async (repo) => {
      const x = await repo.profiles.insert({ traits: '{"t":3}' });
      const y = await repo.profiles.insert({ traits: '{"t":4}', summary: "Plainer." });
      return [x, y] as const;
    });
    expect([v1.version, v2.version, v3[0].version, v3[1].version]).toEqual([1, 2, 3, 4]);
    const rows = await rawRows(a.userId);
    expect(rows.map((r) => r.version)).toEqual([1, 2, 3, 4]);
    expect(rows[0]).toEqual(after1[0]);
    const latest = await db.forUser(a.userId, (repo) => repo.profiles.latest());
    expect(latest).toMatchObject({ id: v3[1].id, version: 4, traits: '{"t":4}', summary: "Plainer." });
  });

  it("versions are per user: B starts at 1 and never sees A's profile", async () => {
    expect(await db.forUser(b.userId, (repo) => repo.profiles.latest())).toBeNull();
    const v = await db.forUser(b.userId, (repo) => repo.profiles.insert({ traits: '{"b":1}' }));
    expect(v.version).toBe(1);
    expect((await db.forUser(a.userId, (repo) => repo.profiles.latest()))?.version).toBe(4);
  });

  it("inkwise_app has no UPDATE grant on writer_profile, so an earlier version can't change", async () => {
    const before = await rawRows(a.userId);
    await client.exec("begin");
    try {
      await client.query(`select set_config('app.user_id', $1, true)`, [a.userId]);
      await expect(client.query(`update writer_profile set version = version + 100`)).rejects.toMatchObject({
        code: "42501",
      });
    } finally {
      await client.exec("rollback");
    }
    expect(await rawRows(a.userId)).toEqual(before);
  });
});

describe("profiles.insert on a unique violation", () => {
  // A test-only trigger stands in for a concurrent insert that took the same version: it
  // raises unique_violation for the first `n` inserts. A sequence counts calls because it is
  // not rolled back with the savepoint.
  async function injectUniqueViolations(n: number) {
    await client.exec("reset role");
    await client.exec(`
      drop trigger if exists inject_unique on writer_profile;
      drop sequence if exists inject_unique_seq;
      create sequence inject_unique_seq;
      grant usage on sequence inject_unique_seq to inkwise_app;
      create or replace function inject_unique() returns trigger language plpgsql as $$
      begin
        if nextval('inject_unique_seq') <= ${n} then
          raise exception 'duplicate key value violates unique constraint "writer_profile_version_key"'
            using errcode = 'unique_violation';
        end if;
        return new;
      end $$;
      create trigger inject_unique before insert on writer_profile for each row execute function inject_unique();
    `);
    await client.exec("set role inkwise_app");
  }

  afterAll(async () => {
    await client.exec("reset role");
    await client.exec("drop trigger if exists inject_unique on writer_profile");
    await client.exec("set role inkwise_app");
  });

  it("retries once and inserts the next version", async () => {
    await injectUniqueViolations(1);
    const v = await db.forUser(b.userId, (repo) => repo.profiles.insert({ traits: '{"b":2}' }));
    expect(v.version).toBe(2);
    expect((await rawRows(b.userId)).map((r) => r.version)).toEqual([1, 2]);
  });

  it("fails after the one retry with an error that holds no query, parameters or ciphertext", async () => {
    await injectUniqueViolations(2);
    const secret = "TRAIT-SECRET-7f3a";
    const err = await db
      .forUser(b.userId, (repo) => repo.profiles.insert({ traits: secret, summary: secret }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoWriteError);
    expect((err as RepoWriteError).message).toBe("profiles.insert failed (SQLSTATE 23505)");
    expect((err as RepoWriteError).code).toBe("23505");
    expect((err as Error).cause).toBeUndefined();
    const dump = JSON.stringify(err, Object.getOwnPropertyNames(err));
    expect(dump).not.toContain(secret);
    expect(dump).not.toMatch(/insert into|params|\\x[0-9a-f]{8}/i);
    expect((await rawRows(b.userId)).map((r) => r.version)).toEqual([1, 2]);
  });
});
