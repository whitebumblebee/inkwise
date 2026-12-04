import { LocalKeyWrapper, newDataKey, type KeyOwner, type KeyWrapper, type WrappedKey } from "@inkwise/core/crypto";
import { MAGIC_LINK_MAX_UNEXPIRED, MAGIC_LINK_TTL_SECONDS } from "@inkwise/core/auth";
import type { GateConfig } from "@inkwise/core/signup";
import { getTableConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../schema/index.ts";
import { userDataTables } from "../schema/registry.ts";
import { insertUsageEvent, insertUser } from "../testing/fixtures.ts";
import { testPg, type TestPg } from "../testing/pg.ts";
import { authRepo, MagicLinkRateLimited, type AuthRepo } from "./auth.ts";
import type { Database } from "./scope.ts";

// Task 14.2: the Auth.js adapter flows on real Postgres (Requirements 1.5, 3.9, 3.11, 4.10).
// Part 1 runs always, on one connection (PGlite, or a throwaway database when
// DATABASE_URL_TEST is set), so the "race" is sequential there. Part 2 runs only with
// DATABASE_URL_TEST: real concurrency over a pg Pool of 8 connections. The code under test
// runs as inkwise_app; checks read as the owner (no RLS).

const KEK = newDataKey();
const local = new LocalKeyWrapper(KEK);
const gate = (cap: number, allowlist: string[] = []): GateConfig => ({ cap, allowlist: new Set(allowlist) });

let t: TestPg;
let database: Database;
const repo = (g: GateConfig, wrapper: KeyWrapper = local): AuthRepo => authRepo(database, { wrapper, gate: g });

/** Reads or writes as the owner (no RLS), then goes back to inkwise_app. */
async function asOwner<T>(text: string, params: unknown[] = []): Promise<T[]> {
  await t.exec("reset role");
  try {
    return (await t.query<T>(text, params)).rows;
  } finally {
    await t.exec("set role inkwise_app");
  }
}

type GateRow = { id: string; waitlisted: boolean; signup_source: string };
const usersByEmail = async (emails: string[]) =>
  asOwner<GateRow>(`select id, waitlisted, signup_source from "user" where email = any($1)`, [emails]);
const countedAdmitted = async () =>
  (
    await asOwner<{ n: number }>(
      `select count(*)::int as n from "user" where waitlisted = false and seeded = false and signup_source <> 'allowlist'`,
    )
  )[0]!.n;

/** The user's DEK as stored, unwrapped with the environment's wrapper. */
async function storedDek(userId: string): Promise<Buffer> {
  const rows = await asOwner<{ wrapped_dek: Buffer | Uint8Array; kek_version: number }>(
    `select wrapped_dek, kek_version from user_key where user_id = $1`,
    [userId],
  );
  expect(rows).toHaveLength(1);
  const { wrapped_dek, kek_version } = rows[0]!;
  return local.unwrap(Buffer.from(wrapped_dek), kek_version, { userId });
}

/**
 * Account deletion done here as the owner, in the design §5 order, because
 * `account.deleteEverything()` (task 14.3) is built in parallel; 14.3/14.4 test the real path.
 */
async function deleteAccountAsOwner(userId: string): Promise<void> {
  const skip = new Set(["user", "user_key", "usage_event"]);
  const leavesFirst = userDataTables()
    .map((tb) => getTableConfig(tb).name)
    .filter((n) => !skip.has(n))
    .reverse();
  await t.exec("reset role");
  try {
    await t.exec("begin");
    await t.query(`delete from user_key where user_id = $1`, [userId]);
    await t.query(`update usage_event set user_id = null where user_id = $1`, [userId]);
    // Names come from the Drizzle schema, never from input.
    for (const name of leavesFirst) await t.query(`delete from "${name}" where user_id = $1`, [userId]);
    await t.query(`delete from "user" where id = $1`, [userId]);
    await t.exec("commit");
  } catch (e) {
    await t.exec("rollback");
    throw e;
  } finally {
    await t.exec("set role inkwise_app");
  }
}

beforeAll(async () => {
  t = await testPg();
  database = t.db;
  await t.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await asOwner(`truncate "user", verification_token, usage_event cascade`);
});

describe(`adapter flows on one connection (${process.env.DATABASE_URL_TEST ? "postgres" : "pglite"})`, () => {
  it("first sign-ins for the last place, one after another: exactly one is admitted (3.9, sequential)", async () => {
    await insertUserAsOwner("early-1@example.com");
    await insertUserAsOwner("early-2@example.com");
    const r = repo(gate(3));
    const emails = ["s1@example.com", "s2@example.com", "s3@example.com", "s4@example.com"];
    for (const email of emails) await r.createUser({ email });
    const rows = await usersByEmail(emails);
    expect(rows.filter((u) => !u.waitlisted)).toHaveLength(1);
    expect(rows.filter((u) => u.waitlisted)).toHaveLength(3);
    expect(await countedAdmitted()).toBe(3);
  });

  it("a Google sign-in after a magic-link sign-in leaves one user with two sign-in methods (1.5)", async () => {
    const r = repo(gate(10));
    // Magic link: the token is issued and used, no user exists yet, so Auth.js creates one.
    const expires = new Date(Date.now() + MAGIC_LINK_TTL_SECONDS * 1000);
    await r.createVerificationToken({ identifier: "Writer@Example.com", token: "hashed-token", expires });
    expect(await r.useVerificationToken({ identifier: "writer@example.com", token: "hashed-token" })).not.toBeNull();
    expect(await r.getUserByEmail("writer@example.com")).toBeNull();
    const created = await r.createUser({ email: "writer@example.com", emailVerified: new Date() });

    // Google: no account row yet, the email matches, so Auth.js links the account to that user.
    expect(await r.getUserByAccount({ provider: "google", providerAccountId: "g-42" })).toBeNull();
    const byEmail = await r.getUserByEmail("WRITER@example.com");
    expect(byEmail?.id).toBe(created.id);
    await r.linkAccount({ userId: byEmail!.id, type: "oidc", provider: "google", providerAccountId: "g-42" });
    await r.createSession({ sessionToken: "s-google", userId: byEmail!.id, expires: new Date(Date.now() + 3_600_000) });

    expect((await r.getUserByAccount({ provider: "google", providerAccountId: "g-42" }))?.id).toBe(created.id);
    const users = await asOwner<{ id: string; email_verified: Date | null }>(`select id, email_verified from "user"`);
    expect(users).toHaveLength(1);
    const providers = await asOwner<{ provider: string }>(`select provider from account where user_id = $1`, [created.id]);
    // The design's sign-in methods: account providers plus "Email link" when email_verified is set.
    const methods = [...providers.map((p) => p.provider), ...(users[0]!.email_verified ? ["email"] : [])];
    expect(methods.sort()).toEqual(["email", "google"]);
    expect((await r.getSessionAndUser("s-google"))?.user.id).toBe(created.id);
  });

  it("every new user, admitted, waitlisted or allowlisted, has an unwrappable user_key and one Personal workspace (3.11)", async () => {
    const r = repo(gate(1, ["judge@example.com"]));
    const admitted = await r.createUser({ email: "first@example.com" });
    const waitlisted = await r.createUser({ email: "second@example.com" });
    const allowlisted = await r.createUser({ email: "judge@example.com" });
    expect([admitted.waitlisted, waitlisted.waitlisted, allowlisted.waitlisted]).toEqual([false, true, false]);
    expect(allowlisted.signupSource).toBe("allowlist");

    const deks: string[] = [];
    for (const u of [admitted, waitlisted, allowlisted]) {
      const dek = await storedDek(u.id);
      expect(dek).toHaveLength(32);
      deks.push(dek.toString("hex"));
      const ws = await asOwner<{ name: string }>(`select name from workspace where user_id = $1`, [u.id]);
      expect(ws).toEqual([{ name: "Personal" }]);
    }
    expect(new Set(deks).size).toBe(3);
    // A key wrapped for one user does not unwrap for another (the owner is in the AAD).
    const [row] = await asOwner<{ wrapped_dek: Buffer | Uint8Array; kek_version: number }>(
      `select wrapped_dek, kek_version from user_key where user_id = $1`,
      [admitted.id],
    );
    await expect(local.unwrap(Buffer.from(row!.wrapped_dek), row!.kek_version, { userId: waitlisted.id })).rejects.toThrow();
  });

  it("a re-sign-in after deletion gets a new id and a new DEK, and old usage stays unlinked (4.10)", async () => {
    const r = repo(gate(10));
    const before = await r.createUser({ email: "again@example.com", emailVerified: new Date() });
    await r.linkAccount({ userId: before.id, type: "oidc", provider: "google", providerAccountId: "g-again" });
    await r.createSession({ sessionToken: "s-old", userId: before.id, expires: new Date(Date.now() + 3_600_000) });
    const oldDek = await storedDek(before.id);
    const usageId = await asOwnerClient((c) => insertUsageEvent(c, before.id, "2026-12-01T08:00:00Z"));

    await deleteAccountAsOwner(before.id);
    expect(await r.getUserByEmail("again@example.com")).toBeNull();
    expect(await r.getUserByAccount({ provider: "google", providerAccountId: "g-again" })).toBeNull();
    expect(await r.getSessionAndUser("s-old")).toBeNull();

    const after = await r.createUser({ email: "again@example.com", emailVerified: new Date() });
    expect(after.id).not.toBe(before.id);
    const newDek = await storedDek(after.id);
    expect(newDek.equals(oldDek)).toBe(false);
    expect(await asOwner(`select 1 from user_key where user_id = $1`, [before.id])).toHaveLength(0);
    expect(await asOwner<{ user_id: string | null }>(`select user_id from usage_event where id = $1`, [usageId])).toEqual([
      { user_id: null },
    ]);
    expect(await asOwner(`select 1 from workspace where user_id = $1`, [after.id])).toHaveLength(1);
  });
});

async function insertUserAsOwner(email: string) {
  return asOwnerClient((c) => insertUser(c, local, email));
}

async function asOwnerClient<T>(fn: (c: TestPg) => Promise<T>): Promise<T> {
  await t.exec("reset role");
  try {
    return await fn(t);
  } finally {
    await t.exec("set role inkwise_app");
  }
}

// ---------------------------------------------------------------------------------------
// Part 2: real concurrency over several connections (DATABASE_URL_TEST only)
// ---------------------------------------------------------------------------------------

/**
 * A fake around the external key service that holds every wrap until `n` callers have
 * arrived, so the gate transactions that follow really start together.
 */
class BarrierWrapper implements KeyWrapper {
  private arrived = 0;
  private release!: () => void;
  private readonly all = new Promise<void>((res) => (this.release = res));
  constructor(
    private readonly inner: KeyWrapper,
    private readonly n: number,
  ) {}
  async wrap(dek: Buffer, owner: KeyOwner): Promise<WrappedKey> {
    const wrapped = await this.inner.wrap(dek, owner);
    if (++this.arrived >= this.n) this.release();
    await this.all;
    return wrapped;
  }
  unwrap(wrapped: Buffer, keyVersion: number, owner: KeyOwner) {
    return this.inner.unwrap(wrapped, keyVersion, owner);
  }
}

describe.runIf(Boolean(process.env.DATABASE_URL_TEST))("adapter flows under real concurrency (pool of 8)", () => {
  let pool: pg.Pool;
  let poolDb: Database;
  const poolRepo = (g: GateConfig, wrapper: KeyWrapper = local) => authRepo(poolDb, { wrapper, gate: g });

  beforeAll(() => {
    if (t.kind !== "postgres" || !t.url) throw new Error("DATABASE_URL_TEST is set but testPg() did not give Postgres");
    pool = new pg.Pool({ connectionString: t.url, max: 8 });
    pool.on("connect", (c) => {
      void c.query("set role inkwise_app");
    });
    poolDb = drizzle({ client: pool, schema }) as unknown as Database;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("the pool runs as inkwise_app on separate backends", async () => {
    const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
    try {
      const rows = await Promise.all(
        clients.map(async (c) => (await c.query<{ who: string; pid: number }>("select current_user as who, pg_backend_pid() as pid")).rows[0]!),
      );
      expect(rows.map((r) => r.who)).toEqual(["inkwise_app", "inkwise_app", "inkwise_app"]);
      expect(new Set(rows.map((r) => r.pid)).size).toBe(3);
    } finally {
      for (const c of clients) c.release();
    }
  });

  it("8 parallel first sign-ins racing for the last place admit exactly one, 10 rounds (3.9)", async () => {
    for (let round = 0; round < 10; round++) {
      await asOwner(`truncate "user" cascade`);
      await insertUserAsOwner(`early-${round}-1@example.com`);
      await insertUserAsOwner(`early-${round}-2@example.com`);
      const emails = Array.from({ length: 8 }, (_, i) => `race-${round}-${i}@example.com`);
      const r = poolRepo(gate(3), new BarrierWrapper(local, emails.length));
      const results = await Promise.all(emails.map((email) => r.createUser({ email })));
      expect(results.filter((u) => !u.waitlisted), `round ${round}`).toHaveLength(1);
      expect(await countedAdmitted(), `round ${round}`).toBe(3);
      const rows = await usersByEmail(emails);
      expect(rows.filter((u) => u.waitlisted)).toHaveLength(7);
      // Waitlisted or not, every one got a key and a workspace in its own transaction (3.11).
      const keys = await asOwner<{ n: number }>(`select count(*)::int as n from user_key where user_id = any($1)`, [rows.map((u) => u.id)]);
      const ws = await asOwner<{ n: number }>(`select count(*)::int as n from workspace where user_id = any($1)`, [rows.map((u) => u.id)]);
      expect([keys[0]!.n, ws[0]!.n]).toEqual([8, 8]);
    }
  });

  it("a newcomer racing an earlier waitlister's admitIfRoom after the cap rises: the waitlister wins, 10 rounds (3.7, 3.9)", async () => {
    for (let round = 0; round < 10; round++) {
      await asOwner(`truncate "user" cascade`);
      await insertUserAsOwner(`admitted-${round}@example.com`);
      const waiter = await poolRepo(gate(1)).createUser({ email: `waiter-${round}@example.com` });
      expect(waiter.waitlisted).toBe(true);
      // The cap rises by one: that place belongs to the waitlister, not to the newcomer.
      const raised = gate(2);
      const [newcomer, admitted] = await Promise.all([
        poolRepo(raised).createUser({ email: `newcomer-${round}@example.com` }),
        poolRepo(raised).admitIfRoom(waiter.id),
      ]);
      expect(admitted, `round ${round}`).toBe(true);
      expect(newcomer.waitlisted, `round ${round}`).toBe(true);
      expect(await countedAdmitted()).toBe(2);
      expect(await poolRepo(raised).waitlistPosition(newcomer.id)).toBe(1);
    }
  });

  it(`12 parallel magic-link requests for one address create exactly ${MAGIC_LINK_MAX_UNEXPIRED} tokens (1.14)`, async () => {
    const r = poolRepo(gate(10));
    const expires = new Date(Date.now() + MAGIC_LINK_TTL_SECONDS * 1000);
    const spellings = ["burst@example.com", "Burst@Example.com", " BURST@example.com "];
    const settled = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        r.createVerificationToken({ identifier: spellings[i % spellings.length]!, token: `tok-${i}`, expires }),
      ),
    );
    const ok = settled.filter((s) => s.status === "fulfilled");
    const refused = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
    expect(ok).toHaveLength(MAGIC_LINK_MAX_UNEXPIRED);
    expect(refused).toHaveLength(12 - MAGIC_LINK_MAX_UNEXPIRED);
    for (const f of refused) expect(f.reason).toBeInstanceOf(MagicLinkRateLimited);
    const rows = await asOwner<{ n: number }>(`select count(*)::int as n from verification_token where identifier = 'burst@example.com'`);
    expect(rows[0]!.n).toBe(MAGIC_LINK_MAX_UNEXPIRED);
  });
});
