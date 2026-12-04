import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pgliteDb, migratedPglite } from "../testing/pglite.ts";
import type { TestPg } from "../testing/pg.ts";
import {
  prng,
  q,
  rowFactory,
  userTableModels,
  type Owner,
} from "../testing/rows.ts";
import { deleteAccount, deletionOrder } from "./account.ts";
import { RepoWriteError } from "./errors.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Feature: 01-foundation, Property 5: A failed deletion changes nothing.
// **Validates: Requirements 4.8**
//
// For arbitrary populations of every User_Data_Table, the deletion's statements are first
// enumerated with a recording connection wrapper; then the deletion is made to fail at
// every statement index in turn (before the statement reaches Postgres, or after it ran and
// its reply was lost), and once at COMMIT. After each failure every row of every table with
// a user_id is byte-identical to before (user_key and usage_event.user_id included), the
// error is a RepoWriteError that carries no email, token or ciphertext, and a retry with no
// fault deletes the account. Faults come from a fake of the connection (PGlite's query and
// transaction), never from a change to account.ts. The code under test runs as inkwise_app
// (SET ROLE), so RLS applies; setup and snapshots run as the owner.

const wrapper = new LocalKeyWrapper(newDataKey());
const models = userTableModels();
const TABLES = models.map((m) => m.name);

let client: PGlite;
let faulty: Db;

type Mode = "before" | "after";
const fault = {
  statements: [] as string[],
  /** Statement index to fail at; -1 for none. */
  failAt: -1,
  mode: "before" as Mode,
  /** Abort the transaction just before PGlite sends COMMIT, so COMMIT itself fails. */
  failCommit: false,
  code: "08006",
  /** Secrets the injected error echoes, as a driver's message and DETAIL can. */
  leak: "",
  fired: false,
};

function injected(text: string, params: unknown): Error {
  fault.fired = true;
  return Object.assign(
    new Error(`injected failure on ${text}: ${fault.leak}`),
    {
      code: fault.code,
      detail: `Key (value)=(${fault.leak}) is referenced`,
      query: text,
      params,
    },
  );
}

/** A fake of the PGlite connection: records each statement and fails one on purpose. */
function faultyClient(inner: PGlite): PGlite {
  type QueryFn = PGlite["query"];
  const wrap = (query: QueryFn): QueryFn =>
    (async (text: string, params?: unknown[], opts?: unknown) => {
      const i = fault.statements.push(text) - 1;
      if (i === fault.failAt && fault.mode === "before")
        throw injected(text, params);
      const result = await query(text, params, opts as Parameters<QueryFn>[2]);
      if (i === fault.failAt && fault.mode === "after")
        throw injected(text, params);
      return result;
    }) as QueryFn;
  const proxy = {
    query: wrap(inner.query.bind(inner)),
    transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      inner.transaction(async (tx) => {
        const result = await fn({
          ...tx,
          query: wrap(tx.query.bind(tx)),
          exec: tx.exec.bind(tx),
          rollback: tx.rollback.bind(tx),
        });
        if (fault.failCommit) {
          // Put the transaction into the aborted state; PGlite's COMMIT then comes back as
          // ROLLBACK and PGlite throws, as a commit-time failure would.
          const err = await tx.exec("select 1/0").then(
            () => null,
            (e: unknown) => e,
          );
          expect((err as { code?: string } | null)?.code).toBe("22012");
          fault.fired = true;
        }
        return result;
      }),
  };
  return proxy as unknown as PGlite;
}

const conn: TestPg = {
  kind: "pglite",
  query: async <T>(text: string, params?: unknown[]) => ({
    rows: (await client.query<T>(text, params)).rows,
  }),
  exec: async (text) => {
    await client.exec(text);
  },
  get db() {
    return pgliteDb(client) as unknown as Database;
  },
  close: () => client.close(),
};
const rows = rowFactory(
  () => conn,
  wrapper,
  () => models,
);

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await client.exec("reset role");
  try {
    return await fn();
  } finally {
    await client.exec("set role inkwise_app");
  }
}

/** Every row of every table with a user_id (all users, and null user_ids), byte for byte. */
async function snapshotAll(): Promise<Record<string, string[]>> {
  return asOwner(async () => {
    const out: Record<string, string[]> = {};
    for (const name of TABLES) {
      const { rows: r } = await client.query<{ j: unknown }>(
        `select to_jsonb(x) as j from ${q(name)} x`,
      );
      out[name] = r.map((x) => JSON.stringify(x.j)).sort();
    }
    return out;
  });
}

/** Emails, session token hashes and ciphertexts (hex) of the given owners' rows. */
function secretsOf(owners: Owner[]): string[] {
  const out: string[] = [];
  for (const o of owners)
    for (const [table, list] of o.rows)
      for (const row of list)
        for (const [col, v] of Object.entries(row)) {
          if (v instanceof Uint8Array) out.push(Buffer.from(v).toString("hex"));
          else if (
            typeof v === "string" &&
            ((table === "user" && col === "email") ||
              col === "session_token_hash")
          )
            out.push(v);
        }
  return out;
}

function expectNoSecrets(err: unknown, secrets: string[]): void {
  const e = err as Error;
  const surfaces = [
    e.message,
    String(e.stack),
    String(e),
    JSON.stringify(e),
    JSON.stringify(Object.entries(e)),
  ].join("\n");
  for (const s of secrets) expect(surfaces).not.toContain(s);
  expect((e as { cause?: unknown }).cause).toBeUndefined();
}

/** The deletion as the API calls it. */
const deleteAs = (d: Db, userId: string) => deleteAccount(d, userId);

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  faulty = createDb(pgliteDb(faultyClient(client)) as unknown as Database, {
    wrapper,
  });
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client.close();
});

const reset = (failAt: number, mode: Mode, failCommit: boolean) => {
  fault.statements = [];
  fault.failAt = failAt;
  fault.mode = mode;
  fault.failCommit = failCommit;
  fault.fired = false;
};

const population = fc.record({
  seed: fc.integer(),
  users: fc.integer({ min: 2, max: 3 }),
  target: fc.nat(),
  /** Extra rows per user per table (beyond each user's own user, user_key and workspace). */
  extra: fc.array(
    fc.array(fc.nat({ max: 2 }), { minLength: 32, maxLength: 32 }),
    {
      minLength: 3,
      maxLength: 3,
    },
  ),
  nullRows: fc.array(fc.nat({ max: 2 }), { minLength: 32, maxLength: 32 }),
  code: fc.constantFrom("08006", "40001", "57014", "23503", "XX000"),
  modes: fc.array(fc.constantFrom<Mode>("before", "after"), {
    minLength: 64,
    maxLength: 64,
  }),
});

describe("Property 5: A failed deletion changes nothing", () => {
  it("leaves every row byte-identical, surfaces a text-free RepoWriteError, and a retry succeeds", async () => {
    await fc.assert(
      fc.asyncProperty(population, async (p) => {
        // A clean database for each run, then the generated population.
        const owners = await asOwner(async () => {
          await client.exec(`truncate ${TABLES.map(q).join(", ")} cascade`);
          const rnd = prng(p.seed);
          const out: Owner[] = [];
          for (let u = 0; u < p.users; u++) {
            const owner = await rows.newOwner();
            for (const [i, m] of models.entries())
              if (!m.singleton)
                for (let k = 0; k < p.extra[u]![i]!; k++)
                  await rows.insertRow(m, owner, rnd);
            out.push(owner);
          }
          for (const [i, m] of models.entries())
            if (m.userIdNullable)
              for (let k = 0; k < p.nullRows[i]!; k++)
                await rows.insertRow(m, null, rnd);
          return out;
        });
        const target = owners[p.target % owners.length]!;
        const secrets = secretsOf(owners);
        fault.code = p.code;
        fault.leak = secrets.join(" ");
        const before = await snapshotAll();

        // 1. Enumerate the statements with the recording wrapper, failing at COMMIT.
        reset(-1, "before", true);
        const commitErr = await deleteAs(faulty, target.id).then(
          () => null,
          (e: unknown) => e,
        );
        expect(fault.fired).toBe(true);
        expect(commitErr).toBeInstanceOf(RepoWriteError);
        expectNoSecrets(commitErr, secrets);
        expect(await snapshotAll()).toEqual(before);
        const statements = [...fault.statements];
        // set_config, user_key, the unlink's count, the unlink, the middle tables, user.
        expect(statements).toHaveLength(4 + deletionOrder().length + 1);
        expect(statements[0]).toMatch(/^select set_config\('app\.user_id'/);
        expect(statements.at(-1)).toMatch(/^delete from "user" /);

        // 2. Fail at every statement index in turn.
        for (const [i, text] of statements.entries()) {
          const mode = p.modes[i]!;
          reset(i, mode, false);
          const err = await deleteAs(faulty, target.id).then(
            () => null,
            (e: unknown) => e,
          );
          const at = `statement ${i} (${mode}): ${text.slice(0, 40)}`;
          expect(fault.fired, at).toBe(true);
          expect(err, at).toBeInstanceOf(RepoWriteError);
          expect((err as RepoWriteError).operation, at).toBe(
            "account.deleteEverything",
          );
          expect((err as RepoWriteError).code, at).toBe(p.code);
          expect((err as RepoWriteError).message, at).toBe(
            `account.deleteEverything failed (SQLSTATE ${p.code})`,
          );
          expectNoSecrets(err, secrets);
          expect(await snapshotAll(), at).toEqual(before);
        }

        // 3. A retry with no fault, on the same connection, deletes the account.
        reset(-1, "before", false);
        const result = await deleteAs(faulty, target.id);
        expect(result.deleted.user).toBe(1);
        expect(result.deleted.user_key).toBe(1);
        const after = await snapshotAll();
        for (const name of TABLES)
          for (const j of after[name]!)
            expect(
              (JSON.parse(j) as { user_id: string | null }).user_id,
            ).not.toBe(target.id);
        // Everyone else's rows are untouched by the retry, too.
        for (const name of TABLES) {
          const others = (list: string[]) =>
            list.filter((j) => {
              const r = JSON.parse(j) as {
                user_id: string | null;
                id?: string;
              };
              return r.user_id !== target.id && r.user_id !== null;
            });
          expect(others(after[name]!), name).toEqual(others(before[name]!));
        }
      }),
      { numRuns: 100 },
    );
  }, 1_800_000);
});
