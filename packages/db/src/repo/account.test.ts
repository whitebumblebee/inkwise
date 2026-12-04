import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { getTableConfig } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { userDataTables } from "../schema/registry.ts";
import {
  insertBook,
  insertDocument,
  insertRevision,
  insertSuggestion,
  insertUsageEvent,
  insertUser,
  type FixtureUser,
} from "../testing/fixtures.ts";
import { migratedPglite, pgliteDb } from "../testing/pglite.ts";
import { deletionOrder } from "./account.ts";
import { RepoWriteError } from "./errors.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Requirements 4.1, 4.4, 4.5, 4.7, 4.8. Code under test runs as inkwise_app (SET ROLE), so
// RLS applies; setup and checks run as the owner (a superuser).

const wrapper = new LocalKeyWrapper(newDataKey());
const TABLES = userDataTables().map((t) => getTableConfig(t).name);
const q = (ident: string) => `"${ident.replaceAll('"', '""')}"`; // identifiers come from the schema

let client: PGlite;
let db: Db;
/** Every SQL statement the recorded db sent, and how many transactions it opened. */
const recorder = {
  statements: [] as string[],
  transactions: 0,
  failOn: null as RegExp | null,
};
let recorded: Db;

/**
 * A recording connection wrapper around the PGlite client (a fake of the connection, not of
 * the repository): logs each statement's text, and can fail one statement on purpose.
 */
function recordingClient(inner: PGlite): PGlite {
  type QueryFn = PGlite["query"];
  const wrap = (query: QueryFn): QueryFn =>
    (async (text: string, params?: unknown[], opts?: unknown) => {
      recorder.statements.push(text);
      if (recorder.failOn?.test(text))
        throw Object.assign(new Error("injected connection failure"), {
          code: "08006",
        });
      return query(text, params, opts as Parameters<QueryFn>[2]);
    }) as QueryFn;
  const proxy = {
    query: wrap(inner.query.bind(inner)),
    transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      inner.transaction((tx) => {
        recorder.transactions += 1;
        return fn({
          ...tx,
          query: wrap(tx.query.bind(tx)),
          exec: tx.exec.bind(tx),
          rollback: tx.rollback.bind(tx),
        });
      }),
  };
  return proxy as unknown as PGlite;
}

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await client.exec("reset role");
  try {
    return await fn();
  } finally {
    await client.exec("set role inkwise_app");
  }
}

/** One or more rows for the user in every User_Data_Table; returns its usage_event ids. */
async function populate(u: FixtureUser, email: string): Promise<string[]> {
  return asOwner(async () => {
    await client.query(
      `update "user" set email_verified = now() where id = $1`,
      [u.userId],
    );
    const bookId = await insertBook(client, u, "A book title");
    const docs = [
      await insertDocument(client, u, "First doc", "2026-11-01T00:00:00Z"),
      await insertDocument(client, u, "Trashed doc", "2026-11-02T00:00:00Z", {
        deleted: true,
      }),
    ];
    await client.query(`update document set book_id = $1 where id = $2`, [
      bookId,
      docs[0],
    ]);
    for (const [i, d] of docs.entries()) {
      const rev = await insertRevision(
        client,
        u,
        d,
        1,
        new Uint8Array([1, 2, i]),
      );
      await insertSuggestion(
        client,
        u,
        d,
        rev,
        `s${i}`,
        "2026-11-03T00:00:00Z",
      );
    }
    await client.query(
      `insert into skill_state (id, user_id, workspace_id, rule_id, genre, level, state)
       values ($1, $2, $3, 'say-it-once', 'blog', '1', '{}')`,
      [uuidv7(), u.userId, u.workspaceId],
    );
    await client.query(
      `insert into writer_profile (id, user_id, workspace_id, version, traits_enc) values ($1, $2, $3, 1, $4)`,
      [uuidv7(), u.userId, u.workspaceId, randomBytes(32)],
    );
    await client.query(
      `insert into session (id, user_id, session_token_hash, expires) values ($1, $2, $3, now() + interval '1 day')`,
      [uuidv7(), u.userId, randomBytes(32).toString("hex")],
    );
    await client.query(
      `insert into account (id, user_id, type, provider, provider_account_id) values ($1, $2, 'oidc', 'google', $3)`,
      [uuidv7(), u.userId, `g-${email}`],
    );
    await client.query(
      `insert into ai_spend_day (id, env, day, scope_key, user_id, reserved_micros, settled_micros)
       values ($1, 'local', '2026-11-03', $2, $3, 10, 20)`,
      [uuidv7(), `user:${u.userId}`, u.userId],
    );
    await client.query(
      `insert into ai_spend_reservation (id, env, day, route, user_id, scope_keys, micros, expires_at)
       values ($1, 'local', '2026-11-03', 'grammar', $2, $3, 10, now() + interval '1 minute')`,
      [uuidv7(), u.userId, [`user:${u.userId}`]],
    );
    return [
      await insertUsageEvent(client, u.userId, "2026-11-03T00:00:00Z"),
      await insertUsageEvent(client, u.userId, "2026-11-04T00:00:00Z"),
    ];
  });
}

/** Rows carrying `userId` in every User_Data_Table, read as the owner. */
async function countsOf(userId: string): Promise<Record<string, number>> {
  return asOwner(async () => {
    const out: Record<string, number> = {};
    for (const name of TABLES) {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from ${q(name)} where user_id = $1`,
        [userId],
      );
      out[name] = rows[0]!.n;
    }
    return out;
  });
}

/** Every row of `userId` in every User_Data_Table, in a stable form, read as the owner. */
async function snapshot(userId: string): Promise<Record<string, string[]>> {
  return asOwner(async () => {
    const out: Record<string, string[]> = {};
    for (const name of TABLES) {
      const { rows } = await client.query<{ j: unknown }>(
        `select to_jsonb(x) as j from ${q(name)} x where user_id = $1`,
        [userId],
      );
      out[name] = rows.map((r) => JSON.stringify(r.j)).sort();
    }
    return out;
  });
}

let n = 0;
async function newUser(): Promise<{
  u: FixtureUser;
  email: string;
  usage: string[];
}> {
  const email = `writer-${++n}-${uuidv7()}@example.com`;
  const u = await asOwner(() => insertUser(client, wrapper, email));
  return { u, email, usage: await populate(u, email) };
}

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  recorded = createDb(
    pgliteDb(recordingClient(client)) as unknown as Database,
    { wrapper },
  );
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(() => {
  recorder.statements = [];
  recorder.transactions = 0;
  recorder.failOn = null;
});

describe("account.summary", () => {
  it("shows the email, the sign-in methods and the user's own row counts only", async () => {
    const a = await newUser();
    await newUser(); // B has the same shape of rows; none of them may be counted.
    const summary = await db.forUser(a.u.userId, (repo) =>
      repo.account.summary(),
    );
    const { usage_event: usage, ...owned } = await countsOf(a.u.userId);
    expect(summary).toEqual({
      email: a.email,
      signInMethods: ["email", "google"],
      counts: owned,
      usageEvents: usage,
    });
    expect(summary.usageEvents).toBe(2);
    expect(Object.keys(summary.counts)[0]).toBe("user_key");
    expect(Object.keys(summary.counts).at(-1)).toBe("user");
  });

  it("lists no email method until the address is verified", async () => {
    const email = `fresh-${uuidv7()}@example.com`;
    const u = await asOwner(() => insertUser(client, wrapper, email));
    const summary = await db.forUser(u.userId, (repo) =>
      repo.account.summary(),
    );
    expect(summary.signInMethods).toEqual([]);
    expect(summary.counts).toMatchObject({
      user: 1,
      user_key: 1,
      workspace: 1,
      document: 0,
    });
  });
});

describe("account.deleteEverything", () => {
  it("sends user_key first, then the usage_event unlink, leaves first, then user, in one transaction", async () => {
    const a = await newUser();
    await recorded.forUser(a.u.userId, (repo) =>
      repo.account.deleteEverything(),
    );
    expect(recorder.transactions).toBe(1);
    expect(recorder.statements[0]).toMatch(
      /^select set_config\('app\.user_id'/,
    );
    const rest = recorder.statements.slice(1);
    // Only reads (the unlink's count guard) and the writes below; nothing else.
    expect(
      rest.filter((s) => !/^(select|delete from|update) /.test(s)),
    ).toEqual([]);
    const writes = rest
      .map((s) => /^(delete from|update) "([^"]+)"/.exec(s))
      .flatMap((m) => (m ? [`${m[1]} ${m[2]}`] : []));
    const middle = deletionOrder().map(
      (t) => `delete from ${getTableConfig(t).name}`,
    );
    expect(writes).toEqual([
      "delete from user_key",
      "update usage_event",
      ...middle,
      "delete from user",
    ]);
    // The unlink's count is read after the user_key delete and before the update.
    const countAt = rest.findIndex((s) =>
      /^select count\(\*\) from "usage_event"/.test(s),
    );
    expect(countAt).toBeGreaterThan(
      rest.findIndex((s) => s.startsWith('delete from "user_key"')),
    );
    expect(countAt).toBeLessThan(
      rest.findIndex((s) => s.startsWith('update "usage_event"')),
    );
    // The middle tables are exactly the design's list, and every child comes before its parents.
    const names = deletionOrder().map((t) => getTableConfig(t).name);
    expect([...names].sort()).toEqual(
      [
        "suggestion",
        "revision",
        "document",
        "book",
        "skill_state",
        "writer_profile",
        "ai_spend_reservation",
        "ai_spend_day",
        "session",
        "account",
        "workspace",
      ].sort(),
    );
    for (const t of deletionOrder())
      for (const fk of getTableConfig(t).foreignKeys) {
        const parent = getTableConfig(fk.reference().foreignTable).name;
        if (names.includes(parent) && parent !== getTableConfig(t).name)
          expect(
            names.indexOf(parent),
            `${getTableConfig(t).name} before ${parent}`,
          ).toBeGreaterThan(names.indexOf(getTableConfig(t).name));
      }
  });

  it("leaves zero rows of the user in every User_Data_Table, keeps usage_event unlinked, and returns the counts", async () => {
    const a = await newUser();
    const b = await newUser();
    const before = await countsOf(a.u.userId);
    // Non-vacuous: the fixture has rows in every User_Data_Table (a new table must be added to populate()).
    for (const name of TABLES)
      expect(before[name], `${name} has rows before deletion`).toBeGreaterThan(
        0,
      );
    const bBefore = await snapshot(b.u.userId);
    const summary = await db.forUser(a.u.userId, (repo) =>
      repo.account.summary(),
    );

    const result = await db.forUser(a.u.userId, (repo) =>
      repo.account.deleteEverything(),
    );

    const { usage_event: usage, ...owned } = before;
    expect(result.deleted).toEqual(owned);
    expect(Object.keys(result.deleted)).toEqual(Object.keys(summary.counts));
    expect(result.usageEventsUnlinked).toBe(usage);
    // Requirement 4.7: the test enumerates every User_Data_Table.
    const after = await countsOf(a.u.userId);
    expect(after).toEqual(Object.fromEntries(TABLES.map((name) => [name, 0])));
    // Requirement 4.5: the usage rows remain, with a null user_id.
    const kept = await asOwner(
      async () =>
        (
          await client.query<{ id: string; user_id: string | null }>(
            `select id, user_id from usage_event where id = any($1::uuid[]) order by id`,
            [a.usage],
          )
        ).rows,
    );
    expect(kept).toEqual(
      [...a.usage].sort().map((id) => ({ id, user_id: null })),
    );
    // Another user's rows are unchanged.
    expect(await snapshot(b.u.userId)).toEqual(bBefore);
    // A second run finds nothing left to delete.
    const again = await db.forUser(a.u.userId, (repo) =>
      repo.account.deleteEverything(),
    );
    expect(Object.values(again.deleted).every((c) => c === 0)).toBe(true);
    expect(again.usageEventsUnlinked).toBe(0);
  });

  it("refuses and rolls back when RLS is bypassed and the unlink would reach other users' rows", async () => {
    const a = await newUser();
    const b = await newUser();
    const aBefore = await snapshot(a.u.userId);
    const bBefore = await snapshot(b.u.userId);
    // As the owner (a superuser) RLS does not apply, so the WHERE-less unlink would hit B too.
    const err = await asOwner(() =>
      db
        .forUser(a.u.userId, (repo) => repo.account.deleteEverything())
        .catch((e: unknown) => e),
    );
    expect(err).toBeInstanceOf(RepoWriteError);
    expect((err as RepoWriteError).message).toBe(
      "account.deleteEverything failed: usage_event unlink count mismatch",
    );
    expect(await snapshot(a.u.userId)).toEqual(aBefore);
    expect(await snapshot(b.u.userId)).toEqual(bBefore);
  });

  it("rolls back every statement when one fails before commit (Requirement 4.8)", async () => {
    const a = await newUser();
    const before = await snapshot(a.u.userId);
    recorder.failOn = /^delete from "user" /;
    const err = await recorded
      .forUser(a.u.userId, (repo) => repo.account.deleteEverything())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoWriteError);
    expect((err as RepoWriteError).message).toBe(
      "account.deleteEverything failed (SQLSTATE 08006)",
    );
    // The user_key delete and the unlink had already run; nothing of either survives.
    expect(
      recorder.statements.some((s) => s.startsWith('delete from "user_key"')),
    ).toBe(true);
    expect(await snapshot(a.u.userId)).toEqual(before);
  });
});
