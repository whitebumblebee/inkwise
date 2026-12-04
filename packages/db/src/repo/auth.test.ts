import type { PGlite } from "@electric-sql/pglite";
import {
  KeysUnavailableError,
  KmsKeyWrapper,
  LocalKeyWrapper,
  newDataKey,
} from "@inkwise/core/crypto";
import { FakeKms } from "@inkwise/core/crypto/fake-kms";
import {
  MAGIC_LINK_MAX_UNEXPIRED,
  MAGIC_LINK_TTL_SECONDS,
} from "@inkwise/core/auth";
import type { GateConfig } from "@inkwise/core/signup";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migratedPglite } from "../testing/pglite.ts";
import {
  authRepo,
  MagicLinkRateLimited,
  sessionTokenHash,
  type AuthRepo,
} from "./auth.ts";
import type { Database } from "./scope.ts";
import { RepoWriteError } from "./errors.ts";

// Requirements 1.2, 1.4, 1.14, 3.2–3.4, 3.6–3.8, 3.11, 7.9. Everything runs as inkwise_app
// (SET ROLE), so row-level security applies and only the `auth` system purpose reaches the
// auth tables. Real concurrency (racing first sign-ins) is task 14.2.

const KEK = newDataKey();
const wrapper = new LocalKeyWrapper(KEK);
const gate = (cap: number, allowlist: string[] = []): GateConfig => ({
  cap,
  allowlist: new Set(allowlist),
});

let client: PGlite;
let database: Database;
let clock = new Date("2026-12-01T08:00:00Z");
const repo = (g: GateConfig): AuthRepo =>
  authRepo(database, { wrapper, gate: g, now: () => clock });

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  clock = new Date("2026-12-01T08:00:00Z");
  await asOwner(`truncate "user", verification_token cascade`, []);
});

/** Reads or writes as the owner (no RLS) to inspect what the repository wrote. */
async function asOwner<T>(text: string, params: unknown[]): Promise<T[]> {
  await client.exec("reset role");
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.exec("set role inkwise_app");
  }
}

const countRows = async (table: string) =>
  (
    await asOwner<{ n: number }>(
      `select count(*)::int as n from "${table}"`,
      [],
    )
  )[0]!.n;

describe("running as inkwise_app", () => {
  it("is the current role, and the auth tables are closed without the auth purpose", async () => {
    const [{ role }] = (
      await client.query<{ role: string }>("select current_user as role")
    ).rows as [{ role: string }];
    expect(role).toBe("inkwise_app");
    await repo(gate(10)).createUser({ email: "a@example.com" });
    // Outside the repository's auth scope the same role sees no users or tokens.
    expect((await client.query(`select id from "user"`)).rows).toHaveLength(0);
    expect(
      (await client.query(`select token from verification_token`)).rows,
    ).toHaveLength(0);
  });
});

describe("createUser", () => {
  it("creates the user, a wrapped data key with its key version, and a Personal workspace (3.11)", async () => {
    const u = await repo(gate(10)).createUser({
      email: "new@example.com",
      name: "New",
    });
    expect(u).toMatchObject({
      email: "new@example.com",
      name: "New",
      waitlisted: false,
      signupSource: "open",
    });
    const [row] = await asOwner<{
      user_id: string;
      admitted_at: Date | null;
      seeded: boolean;
    }>(`select user_id, admitted_at, seeded from "user" where id = $1`, [u.id]);
    expect(row).toMatchObject({ user_id: u.id, seeded: false });
    expect(row!.admitted_at).not.toBeNull();
    const [key] = await asOwner<{ kek_version: number }>(
      `select kek_version from user_key where user_id = $1`,
      [u.id],
    );
    expect(key!.kek_version).toBe(LocalKeyWrapper.KEY_VERSION);
    const ws = await asOwner<{ name: string }>(
      `select name from workspace where user_id = $1`,
      [u.id],
    );
    expect(ws).toEqual([{ name: "Personal" }]);
  });

  it("stores the data key so the user's scope can unwrap it", async () => {
    const u = await repo(gate(10)).createUser({ email: "k@example.com" });
    const [key] = await asOwner<{ wrapped_dek: Buffer; kek_version: number }>(
      `select wrapped_dek, kek_version from user_key where user_id = $1`,
      [u.id],
    );
    const dek = await wrapper.unwrap(
      Buffer.from(key!.wrapped_dek),
      key!.kek_version,
      { userId: u.id },
    );
    expect(dek).toHaveLength(32);
  });

  it("lower-cases and trims the email, and finds the user by any casing", async () => {
    const r = repo(gate(10));
    const u = await r.createUser({ email: "  Mixed.Case@Example.COM " });
    expect(u.email).toBe("mixed.case@example.com");
    expect((await r.getUserByEmail("MIXED.case@example.com"))?.id).toBe(u.id);
    // The same address in another casing is the same person: a second user is refused.
    await expect(
      r.createUser({ email: "mixed.case@EXAMPLE.com" }),
    ).rejects.toBeInstanceOf(RepoWriteError);
    expect(await countRows("user")).toBe(1);
  });

  it("creates nothing when KMS is unavailable during wrap (7.9)", async () => {
    const kms = new FakeKms();
    kms.failWith = Object.assign(new Error("14 UNAVAILABLE"), {
      code: 14,
      details: "unavailable",
    });
    const kmsWrapper = new KmsKeyWrapper(
      "projects/p/locations/asia-southeast1/keyRings/inkwise/cryptoKeys/k",
      kms,
    );
    const r = authRepo(database, { wrapper: kmsWrapper, gate: gate(10) });
    await expect(
      r.createUser({ email: "kms@example.com" }),
    ).rejects.toBeInstanceOf(KeysUnavailableError);
    expect(await countRows("user")).toBe(0);
    expect(await countRows("user_key")).toBe(0);
    expect(await countRows("workspace")).toBe(0);
  });

  it("keeps the email out of the error when the insert fails", async () => {
    const r = repo(gate(10));
    await r.createUser({ email: "secret.person@example.com" });
    const e = await r
      .createUser({ email: "secret.person@example.com" })
      .catch((err: unknown) => err);
    expect(e).toBeInstanceOf(RepoWriteError);
    expect((e as RepoWriteError).code).toBe("23505");
    expect(
      JSON.stringify({
        m: (e as Error).message,
        s: (e as Error).stack,
        ...(e as object),
      }),
    ).not.toContain("secret.person");
  });
});

describe("the signup gate in createUser", () => {
  it("admits below the cap and waitlists at the cap (3.2, 3.3)", async () => {
    const r = repo(gate(2));
    const a = await r.createUser({ email: "a@example.com" });
    const b = await r.createUser({ email: "b@example.com" });
    const c = await r.createUser({ email: "c@example.com" });
    expect([a.waitlisted, b.waitlisted, c.waitlisted]).toEqual([
      false,
      false,
      true,
    ]);
    const [row] = await asOwner<{ admitted_at: Date | null }>(
      `select admitted_at from "user" where id = $1`,
      [c.id],
    );
    expect(row!.admitted_at).toBeNull();
    // A waitlisted user also gets a data key and a workspace (3.11).
    expect(
      await asOwner(`select 1 from user_key where user_id = $1`, [c.id]),
    ).toHaveLength(1);
    expect(
      await asOwner(`select 1 from workspace where user_id = $1`, [c.id]),
    ).toHaveLength(1);
  });

  it("waitlists a newcomer behind an earlier waitlister when the cap is raised by one", async () => {
    await repo(gate(0)).createUser({ email: "early@example.com" });
    // The cap goes from 0 to 1: the one place belongs to the person already waiting.
    const late = await repo(gate(1)).createUser({ email: "late@example.com" });
    expect(late.waitlisted).toBe(true);
    // Two people now wait. At cap 2 both places are theirs; at cap 3 the third is free.
    const blocked = await repo(gate(2)).createUser({
      email: "blocked@example.com",
    });
    expect(blocked.waitlisted).toBe(true);
    await asOwner(`delete from "user" where id = $1`, [blocked.id]);
    const later = await repo(gate(3)).createUser({
      email: "later@example.com",
    });
    expect(later.waitlisted).toBe(false);
  });

  it("admits allowlisted signups at the cap without using up a place (3.4)", async () => {
    const r = repo(gate(1, ["judge@example.com"]));
    await r.createUser({ email: "a@example.com" });
    const judge = await r.createUser({ email: "Judge@Example.com" });
    expect(judge).toMatchObject({
      waitlisted: false,
      signupSource: "allowlist",
    });
    const r2 = repo(gate(2, ["judge@example.com"]));
    // The judge isn't counted, so the second open place is still free.
    expect((await r2.createUser({ email: "b@example.com" })).waitlisted).toBe(
      false,
    );
  });

  it("does not count seeded users", async () => {
    const r = repo(gate(1));
    const s = await r.createUser({ email: "seed@example.com" });
    await asOwner(`update "user" set seeded = true where id = $1`, [s.id]);
    expect((await r.createUser({ email: "real@example.com" })).waitlisted).toBe(
      false,
    );
  });
});

describe("admitIfRoom and waitlistPosition", () => {
  it("admits waitlisters in join order when the cap is raised (3.7)", async () => {
    await repo(gate(1)).createUser({ email: "admitted@example.com" });
    const w1 = await repo(gate(1)).createUser({ email: "w1@example.com" });
    const w2 = await repo(gate(1)).createUser({ email: "w2@example.com" });
    const w3 = await repo(gate(1)).createUser({ email: "w3@example.com" });
    const raised = repo(gate(3));
    expect(await raised.waitlistPosition(w1.id)).toBe(1);
    expect(await raised.waitlistPosition(w3.id)).toBe(3);

    // w3 asks first: two places, but w1 and w2 are ahead, so w3 waits.
    expect(await raised.admitIfRoom(w3.id)).toBe(false);
    // w2 asks before w1: position 2 fits (1 counted + 2 <= 3), w1's place stays free.
    expect(await raised.admitIfRoom(w2.id)).toBe(true);
    expect(await raised.waitlistPosition(w2.id)).toBeNull();
    expect(await raised.admitIfRoom(w1.id)).toBe(true);
    // The cap is now full: w3 is first in line but still waits.
    expect(await raised.waitlistPosition(w3.id)).toBe(1);
    expect(await raised.admitIfRoom(w3.id)).toBe(false);

    const [row] = await asOwner<{
      waitlisted: boolean;
      admitted_at: Date | null;
    }>(`select waitlisted, admitted_at from "user" where id = $1`, [w1.id]);
    expect(row!.waitlisted).toBe(false);
    expect(row!.admitted_at).not.toBeNull();
    expect((await raised.getUser(w1.id))?.waitlisted).toBe(false);
  });

  it("admits a waitlister whose email joins the allowlist, recording the source (3.8)", async () => {
    await repo(gate(0)).createUser({ email: "first@example.com" });
    const w = await repo(gate(0)).createUser({ email: "judge@example.com" });
    expect(await repo(gate(0)).admitIfRoom(w.id)).toBe(false);
    const r = repo(gate(0, ["judge@example.com"]));
    expect(await r.admitIfRoom(w.id)).toBe(true);
    expect(await r.getUser(w.id)).toMatchObject({
      waitlisted: false,
      signupSource: "allowlist",
    });
  });

  it("returns true for an admitted user and false for an unknown id", async () => {
    const r = repo(gate(5));
    const a = await r.createUser({ email: "a@example.com" });
    expect(await r.admitIfRoom(a.id)).toBe(true);
    expect(await r.waitlistPosition(a.id)).toBeNull();
    expect(await r.admitIfRoom("0190f3a2-0000-7000-8000-00000000dead")).toBe(
      false,
    );
    expect(await r.admitIfRoom("not-a-uuid")).toBe(false);
  });
});

describe("users and accounts", () => {
  it("links Google to a magic-link user: one user, two sign-in methods, no OAuth tokens (1.5)", async () => {
    const r = repo(gate(5));
    const u = await r.createUser({
      email: "both@example.com",
      emailVerified: clock,
    });
    const linked = await r.linkAccount({
      userId: u.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "g-123",
      access_token: "ya29.secret",
      refresh_token: "1//refresh",
      id_token: "eyJ.id",
    });
    expect(linked).toEqual({
      userId: u.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "g-123",
    });
    expect(
      (
        await r.getUserByAccount({
          provider: "google",
          providerAccountId: "g-123",
        })
      )?.id,
    ).toBe(u.id);
    expect(
      await r.getUserByAccount({
        provider: "google",
        providerAccountId: "other",
      }),
    ).toBeNull();
    expect(await countRows("user")).toBe(1);
    const dump = JSON.stringify(await asOwner(`select * from account`, []));
    expect(dump).not.toMatch(/ya29|refresh|eyJ/);
  });

  it("updates a user and lower-cases a new email", async () => {
    const r = repo(gate(5));
    const u = await r.createUser({ email: "old@example.com" });
    const v = new Date("2026-12-01T09:00:00Z");
    const updated = await r.updateUser({
      id: u.id,
      email: "New@Example.com",
      emailVerified: v,
      name: "N",
    });
    expect(updated).toMatchObject({
      email: "new@example.com",
      emailVerified: v,
      name: "N",
    });
    expect(await r.getUser("not-a-uuid")).toBeNull();
    await expect(
      r.updateUser({ id: "0190f3a2-0000-7000-8000-00000000dead", name: "x" }),
    ).rejects.toBeInstanceOf(RepoWriteError);
  });
});

describe("sessions", () => {
  it("stores only sha256(token) and finds the session by the raw token", async () => {
    const r = repo(gate(5));
    const u = await r.createUser({ email: "s@example.com" });
    const token = "raw-session-token-0123456789";
    const expires = new Date(clock.getTime() + 3600_000);
    expect(
      await r.createSession({ sessionToken: token, userId: u.id, expires }),
    ).toEqual({
      sessionToken: token,
      userId: u.id,
      expires,
    });
    const rows = await asOwner<Record<string, unknown>>(
      `select * from session`,
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.session_token_hash).toBe(sessionTokenHash(token));
    expect(sessionTokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(token);

    const found = await r.getSessionAndUser(token);
    expect(found?.session).toEqual({
      sessionToken: token,
      userId: u.id,
      expires,
    });
    expect(found?.user.id).toBe(u.id);
    // The hash itself is not a valid cookie.
    expect(await r.getSessionAndUser(sessionTokenHash(token))).toBeNull();
  });

  it("returns null for an expired session", async () => {
    const r = repo(gate(5));
    const u = await r.createUser({ email: "e@example.com" });
    await r.createSession({
      sessionToken: "t-expiring",
      userId: u.id,
      expires: new Date(clock.getTime() + 1000),
    });
    expect(await r.getSessionAndUser("t-expiring")).not.toBeNull();
    clock = new Date(clock.getTime() + 1000);
    expect(await r.getSessionAndUser("t-expiring")).toBeNull();
  });

  it("extends and deletes a session by its raw token", async () => {
    const r = repo(gate(5));
    const u = await r.createUser({ email: "d@example.com" });
    await r.createSession({
      sessionToken: "t1",
      userId: u.id,
      expires: new Date(clock.getTime() + 1000),
    });
    const later = new Date(clock.getTime() + 86_400_000);
    expect(
      await r.updateSession({ sessionToken: "t1", expires: later }),
    ).toEqual({
      sessionToken: "t1",
      userId: u.id,
      expires: later,
    });
    expect(
      await r.updateSession({ sessionToken: "missing", expires: later }),
    ).toBeNull();
    expect((await r.deleteSession("t1"))?.userId).toBe(u.id);
    expect(await r.getSessionAndUser("t1")).toBeNull();
    expect(await r.deleteSession("t1")).toBeNull();
  });
});

describe("verification tokens", () => {
  const expiresIn = (s: number) => new Date(clock.getTime() + s * 1000);

  it("is single-use: the first use returns the token, the second returns null", async () => {
    const r = repo(gate(5));
    await r.createVerificationToken({
      identifier: "m@example.com",
      token: "hashed-1",
      expires: expiresIn(900),
    });
    expect(
      await r.useVerificationToken({
        identifier: "m@example.com",
        token: "hashed-1",
      }),
    ).toEqual({
      identifier: "m@example.com",
      token: "hashed-1",
      expires: expiresIn(900),
    });
    expect(
      await r.useVerificationToken({
        identifier: "m@example.com",
        token: "hashed-1",
      }),
    ).toBeNull();
    expect(await countRows("verification_token")).toBe(0);
  });

  it("stores the identifier lower-cased and matches it in any casing", async () => {
    const r = repo(gate(5));
    const t = await r.createVerificationToken({
      identifier: " Mail@Example.COM",
      token: "h",
      expires: expiresIn(900),
    });
    expect(t.identifier).toBe("mail@example.com");
    expect(
      (
        await r.useVerificationToken({
          identifier: "MAIL@example.com",
          token: "h",
        })
      )?.token,
    ).toBe("h");
  });

  it("refuses the sixth unexpired link for an address and writes nothing (1.14)", async () => {
    const r = repo(gate(5));
    for (let i = 0; i < MAGIC_LINK_MAX_UNEXPIRED; i++) {
      await r.createVerificationToken({
        identifier: i % 2 ? "rl@example.com" : "RL@example.com",
        token: `h${i}`,
        expires: expiresIn(MAGIC_LINK_TTL_SECONDS),
      });
    }
    const e = await r
      .createVerificationToken({
        identifier: "Rl@Example.com",
        token: "h-extra",
        expires: expiresIn(900),
      })
      .catch((err: unknown) => err);
    expect(e).toBeInstanceOf(MagicLinkRateLimited);
    expect((e as Error).message).not.toContain("rl@");
    expect(await countRows("verification_token")).toBe(
      MAGIC_LINK_MAX_UNEXPIRED,
    );
    // Another address is unaffected.
    await expect(
      r.createVerificationToken({
        identifier: "other@example.com",
        token: "o",
        expires: expiresIn(900),
      }),
    ).resolves.toMatchObject({ identifier: "other@example.com" });
    // Once the first links expire, sending works again.
    clock = new Date(clock.getTime() + MAGIC_LINK_TTL_SECONDS * 1000);
    await expect(
      r.createVerificationToken({
        identifier: "rl@example.com",
        token: "h-after",
        expires: expiresIn(900),
      }),
    ).resolves.toMatchObject({ token: "h-after" });
  });
});
