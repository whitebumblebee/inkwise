import { rmSync } from "node:fs";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testPg, type TestPg } from "../testing/pg.ts";
import { migrationsUpTo } from "../testing/pglite.ts";
import {
  insertSql,
  prng,
  q,
  rowFactory,
  userTableModels,
  type Owner,
  type Row,
  type TableModel,
} from "../testing/rows.ts";
import { createDb, type Db, type UserRepo } from "./scope.ts";

// Feature: 01-foundation, Property 6: Per-user isolation across every repository method
// **Validates: Requirements 6.1, 6.4, 6.5, 6.6, 6.9**
//
// Runs on PGlite by default, or on a throwaway database on DATABASE_URL_TEST. Every check of
// the code under test runs as `inkwise_app` (SET ROLE / SET LOCAL ROLE); setup and the
// control run as the owner (a superuser, so RLS does not apply to it).
//
// Evidence mode: INKWISE_ISOLATION_MIGRATIONS=<n> applies only the first n migrations and
// creates the bare `inkwise_app` role with table grants if it is missing (no policies, no
// FORCE). With n=1 (migration 0000 alone) this property must fail.

const PROPERTY =
  "Feature: 01-foundation, Property 6: Per-user isolation across every repository method";
const RLS_VIOLATION = "42501"; // insufficient_privilege: what Postgres raises for an RLS refusal

/** Every Drizzle table with user_id: the set the database must hold with all migrations. */
const schemaModels = userTableModels();
/**
 * The tables this run checks. With all migrations: every schema table (the first test
 * asserts the database holds exactly that set, so nothing is skipped silently). In evidence
 * mode: only the schema tables that exist after the selected migrations, each limited to
 * the columns that exist then.
 */
let models: TableModel[] = schemaModels;
/** user_id tables in the database, and every table's columns, read after migrating. */
let dbUserTables: string[] = [];
const dbColumns = new Map<string, Set<string>>();
const modelOf = (name: string) => models.find((m) => m.name === name);

let t: TestPg;
let db: Db;
let migrationsDir: string | undefined;
const wrapper = new LocalKeyWrapper(newDataKey());
const evidenceMode = Boolean(process.env.INKWISE_ISOLATION_MIGRATIONS);

beforeAll(async () => {
  const upTo = process.env.INKWISE_ISOLATION_MIGRATIONS;
  migrationsDir = upTo ? migrationsUpTo(Number(upTo)) : undefined;
  t = await testPg(migrationsDir ? { migrationsFolder: migrationsDir } : {});
  const { rows } = await t.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
     where table_schema = 'public'`,
  );
  for (const r of rows)
    dbColumns.set(
      r.table_name,
      (dbColumns.get(r.table_name) ?? new Set()).add(r.column_name),
    );
  dbUserTables = [...dbColumns]
    .filter(([, cols]) => cols.has("user_id"))
    .map(([name]) => name)
    .sort();
  if (evidenceMode) {
    // Only what exists after the selected migrations; parents-first order is kept.
    models = schemaModels
      .filter((m) => dbColumns.has(m.name))
      .map((m) => {
        const cols = dbColumns.get(m.name)!;
        return {
          ...m,
          columns: m.columns.filter((c) => cols.has(c.name)),
          fks: m.fks.filter(
            (f) => cols.has(f.column) && dbColumns.has(f.table),
          ),
        };
      });
  }
  if (upTo) {
    await t.exec(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inkwise_app') THEN
        CREATE ROLE inkwise_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
      END IF; END $$;
      GRANT USAGE ON SCHEMA public TO inkwise_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO inkwise_app;`);
  }
  db = createDb(t.db, { wrapper });
}, 120_000);

afterAll(async () => {
  await t?.close();
  if (migrationsDir) rmSync(migrationsDir, { recursive: true, force: true });
});

// Row building (shared with the account-deletion property): testing/rows.ts.
const factory = rowFactory(
  () => t,
  wrapper,
  () => models,
);
const { genRow, insertRow, newOwner, snapshot, nullRows } = factory;

/** Every uuid in the owner's rows: ids, foreign keys and the user id itself. */
function uuidsOf(owner: Owner): Set<string> {
  const ids = new Set<string>([owner.id]);
  for (const [name, rows] of owner.rows) {
    const uuidCols = modelOf(name)!
      .columns.filter((c) => c.columnType === "PgUUID")
      .map((c) => c.name);
    for (const r of rows)
      for (const c of uuidCols) if (typeof r[c] === "string") ids.add(r[c]);
  }
  return ids;
}

const sqlState = (e: unknown) => (e as { code?: unknown }).code;

/** Runs a write that RLS may refuse; only an RLS refusal (42501) is accepted, anything else fails. */
async function writeAllowingRlsRefusal(text: string): Promise<void> {
  await t.exec("savepoint w");
  try {
    await t.exec(text);
    await t.exec("release savepoint w");
  } catch (e) {
    if (sqlState(e) !== RLS_VIOLATION) throw e;
    await t.exec("rollback to savepoint w");
  }
}

/** A transaction as inkwise_app, with app.user_id set when `userId` is given; always rolled back. */
async function asApp<T>(
  userId: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  await t.exec("begin");
  try {
    await t.exec("set local role inkwise_app");
    if (userId)
      await t.query(`select set_config('app.user_id', $1, true)`, [userId]);
    return await fn();
  } finally {
    await t.exec("rollback");
  }
}

/**
 * One probe per UserRepo method: calls it under `me` with `them`'s ids where it takes ids,
 * and returns every id it surfaced. The mapped type makes a new repository or method a
 * compile error here until it has a probe.
 */
type Probe = (me: Owner, them: Owner) => Promise<string[]>;
const probes: { [R in keyof UserRepo]: { [M in keyof UserRepo[R]]: Probe } } = {
  documents: {
    list: async (me) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await db.forUser(me.id, (repo) =>
          repo.documents.list({ cursor }),
        );
        seen.push(...page.items.map((d) => d.id));
        cursor = page.nextCursor;
      } while (cursor);
      // Positive control: the probe really reads, so an empty result can't pass by accident.
      const live = (me.rows.get("document") ?? [])
        .filter((d) => d.deleted_at === null)
        .map((d) => d.id);
      expect([...seen].sort()).toEqual([...live].sort());
      return seen;
    },
    get: async (me, them) => {
      const seen: string[] = [];
      const ids = [
        ...(them.rows.get("document") ?? []),
        ...(me.rows.get("document") ?? []),
      ].map((d) => d.id as string);
      for (const id of ids) {
        const doc = await db.forUser(me.id, (repo) => repo.documents.get(id));
        if (doc) seen.push(doc.id);
      }
      const mine = (me.rows.get("document") ?? []).map((d) => d.id);
      expect([...seen].sort()).toEqual([...mine].sort());
      return seen;
    },
  },
  books: {
    get: (me, them) =>
      probeGet(me, them, "book", (id) =>
        db.forUser(me.id, (repo) => repo.books.get(id)),
      ),
  },
  revisions: {
    latest: async (me, them) => {
      const seen: string[] = [];
      for (const d of [
        ...rowsOf(them, "document"),
        ...rowsOf(me, "document"),
      ]) {
        const rev = await db.forUser(me.id, (repo) =>
          repo.revisions.latest(d.id as string),
        );
        if (rev) seen.push(rev.id, rev.documentId);
      }
      // Positive control: each of my documents with revisions yields its highest number.
      const expected = rowsOf(me, "document").flatMap((d) => {
        const revs = rowsOf(me, "revision").filter(
          (r) => r.document_id === d.id,
        );
        if (revs.length === 0) return [];
        const top = revs.reduce((x, y) =>
          (y.number as number) > (x.number as number) ? y : x,
        );
        return [top.id as string, d.id as string];
      });
      expect([...seen].sort()).toEqual([...expected].sort());
      return seen;
    },
  },
  suggestions: {
    get: (me, them) =>
      probeGet(me, them, "suggestion", (id) =>
        db.forUser(me.id, (repo) => repo.suggestions.get(id)),
      ),
    listForRevision: async (me, them) => {
      const seen: string[] = [];
      for (const r of [
        ...rowsOf(them, "revision"),
        ...rowsOf(me, "revision"),
      ]) {
        let cursor: string | null = null;
        do {
          const page = await db.forUser(me.id, (repo) =>
            repo.suggestions.listForRevision(r.id as string, { cursor }),
          );
          seen.push(
            ...page.items.flatMap((s) => [s.id, s.revisionId, s.documentId]),
          );
          cursor = page.nextCursor;
        } while (cursor);
      }
      const expected = rowsOf(me, "suggestion").flatMap((s) => [
        s.id as string,
        s.revision_id as string,
        s.document_id as string,
      ]);
      expect([...seen].sort()).toEqual([...expected].sort());
      return seen;
    },
  },
  profiles: {
    latest: async (me) => {
      const profile = await db.forUser(me.id, (repo) => repo.profiles.latest());
      const mine = rowsOf(me, "writer_profile").filter(
        (p) => p.workspace_id === personalWs(me),
      );
      const top = mine.reduce<Row | null>(
        (x, y) => (x && (x.version as number) >= (y.version as number) ? x : y),
        null,
      );
      expect(profile?.id ?? null).toBe(top?.id ?? null);
      return profile ? [profile.id] : [];
    },
    insert: async (me) => {
      const mine = rowsOf(me, "writer_profile").filter(
        (p) => p.workspace_id === personalWs(me),
      );
      const max = Math.max(0, ...mine.map((p) => p.version as number));
      const made = await db.forUser(me.id, (repo) =>
        repo.profiles.insert({ traits: '{"probe":true}' }),
      );
      expect(made.version).toBe(max + 1);
      // The new row is mine: record it so the raw-select checks below count it.
      me.rows.set("writer_profile", [
        ...rowsOf(me, "writer_profile"),
        {
          id: made.id,
          user_id: me.id,
          workspace_id: personalWs(me),
          version: made.version,
        },
      ]);
      return [made.id];
    },
  },
  skillStates: {
    list: async (me) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await db.forUser(me.id, (repo) =>
          repo.skillStates.list({ cursor }),
        );
        seen.push(...page.items.map((s) => s.id));
        cursor = page.nextCursor;
      } while (cursor);
      const expected = rowsOf(me, "skill_state")
        .filter((s) => s.workspace_id === personalWs(me))
        .map((s) => s.id as string);
      expect([...seen].sort()).toEqual([...expected].sort());
      return seen;
    },
    upsert: async (me, them) => {
      // Their (rule, genre) when they have one, so a conflict on B's row would show.
      const theirs = rowsOf(them, "skill_state")[0];
      const ruleId =
        (theirs?.rule_id as string | undefined) ?? `rule-${uuidv7()}`;
      const genre = (theirs?.genre as "blog" | undefined) ?? "blog";
      const first = await db.forUser(me.id, (repo) =>
        repo.skillStates.upsert({
          ruleId,
          genre,
          state: {
            level: 1,
            credit: 0,
            fixDays: [],
            repeats: [],
            selfFixes: 0,
          },
        }),
      );
      const second = await db.forUser(me.id, (repo) =>
        repo.skillStates.upsert({
          ruleId,
          genre,
          state: {
            level: 2,
            credit: 1,
            fixDays: [1],
            repeats: [],
            selfFixes: 1,
          },
        }),
      );
      expect(second.id).toBe(first.id);
      me.rows.set("skill_state", [
        ...rowsOf(me, "skill_state"),
        { id: first.id, user_id: me.id, workspace_id: personalWs(me) },
      ]);
      return [first.id];
    },
  },
  usage: {
    list: async (me) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await db.forUser(me.id, (repo) =>
          repo.usage.list({ cursor }),
        );
        seen.push(...page.items.map((e) => e.id));
        cursor = page.nextCursor;
      } while (cursor);
      // Exactly my rows: none of theirs and none of the null-user rows (Requirement 6.9).
      const expected = rowsOf(me, "usage_event").map((e) => e.id as string);
      expect([...seen].sort()).toEqual([...expected].sort());
      expect(
        seen.filter((id) =>
          (nullRows.get("usage_event") ?? []).some((r) => r.id === id),
        ),
      ).toEqual([]);
      return seen;
    },
  },
  account: {
    summary: async (me) => {
      const s = await db.forUser(me.id, (repo) => repo.account.summary());
      // Positive control: exactly my rows in every user table (none of theirs), by count.
      expect(Object.keys(s.counts).sort()).toEqual(
        models
          .map((m) => m.name)
          .filter((n) => n !== "usage_event")
          .sort(),
      );
      expect(s.counts).toEqual(
        Object.fromEntries(
          Object.keys(s.counts).map((n) => [n, rowsOf(me, n).length]),
        ),
      );
      expect(s.usageEvents).toBe(rowsOf(me, "usage_event").length);
      return [];
    },
    deleteEverything: async (_me, them) => {
      // Deleting `me` would empty the rows the raw checks below rely on, so the probe
      // deletes a third user C with rows in every user table, built as the owner.
      const c = await asOwnerRole(async () => {
        const owner = await newOwner();
        const rnd = prng(factory.nextSeq());
        for (const m of models)
          if (!m.singleton) await insertRow(m, owner, rnd);
        return owner;
      });
      const theirsBefore = await asOwnerRole(() => snapshot(them.id));
      const result = await db.forUser(c.id, (repo) =>
        repo.account.deleteEverything(),
      );
      // Positive control: every row of C was deleted, and the counts say so.
      expect(result.deleted).toEqual(
        Object.fromEntries(
          models
            .filter((m) => m.name !== "usage_event")
            .map((m) => [m.name, rowsOf(c, m.name).length]),
        ),
      );
      const cUsage = rowsOf(c, "usage_event");
      expect(result.usageEventsUnlinked).toBe(cUsage.length);
      await asOwnerRole(async () => {
        for (const n of Object.values(await snapshot(c.id)))
          expect(n, "C's rows remain after deleteEverything").toEqual([]);
        const { rows } = await t.query<{ user_id: string | null }>(
          `select user_id from usage_event where id = any($1::uuid[])`,
          [cUsage.map((r) => r.id)],
        );
        expect(rows).toEqual(cUsage.map(() => ({ user_id: null })));
        expect(
          await snapshot(them.id),
          "deleteEverything changed B's rows",
        ).toEqual(theirsBefore);
      });
      nullRows.set("usage_event", [
        ...(nullRows.get("usage_event") ?? []),
        ...cUsage.map((r) => ({ ...r, user_id: null })),
      ]);
      return [];
    },
  },
};

/** Runs `fn` as the owner (RLS off), then switches back to inkwise_app. */
async function asOwnerRole<T>(fn: () => Promise<T>): Promise<T> {
  await t.exec("reset role");
  try {
    return await fn();
  } finally {
    await t.exec("set role inkwise_app");
  }
}

/**
 * The tables each repository reads (besides user_key, which every scope reads). The mapped
 * type makes a new repository a compile error here until its tables are named.
 */
const probeTables: { [R in keyof UserRepo]: string[] } = {
  documents: ["document"],
  books: ["book"],
  revisions: ["revision", "document"],
  suggestions: ["suggestion", "revision", "document"],
  profiles: ["writer_profile", "workspace"],
  skillStates: ["skill_state", "workspace"],
  usage: ["usage_event"],
  // Account summary and deletion touch every user table.
  account: schemaModels.map((m) => m.name),
};

/**
 * Evidence mode only: a repository can't run when a table it reads is missing, or lacks a
 * column the schema declares (the repository selects it). Always false with all migrations.
 */
function probeUnavailable(repoName: keyof UserRepo): boolean {
  if (!evidenceMode) return false;
  return ["user_key", ...probeTables[repoName]].some((name) => {
    const cols = dbColumns.get(name);
    const declared = schemaModels.find((m) => m.name === name)?.columns ?? [];
    return !cols || declared.some((c) => !cols.has(c.name));
  });
}

function rowsOf(owner: Owner, table: string): Row[] {
  return owner.rows.get(table) ?? [];
}

/** The owner's personal workspace as the repository picks it: the lowest (UUIDv7) id. */
function personalWs(owner: Owner): string {
  return rowsOf(owner, "workspace")
    .map((w) => w.id as string)
    .sort()[0]!;
}

/** Calls a `get` with every id of `table` from both owners; only mine may come back. */
async function probeGet(
  me: Owner,
  them: Owner,
  table: string,
  get: (id: string) => Promise<{ id: string } | null>,
): Promise<string[]> {
  const seen: string[] = [];
  for (const r of [...rowsOf(them, table), ...rowsOf(me, table)]) {
    const got = await get(r.id as string);
    if (got) seen.push(got.id);
  }
  expect([...seen].sort()).toEqual(
    rowsOf(me, table)
      .map((r) => r.id as string)
      .sort(),
  );
  return seen;
}

describe(PROPERTY, () => {
  it("checks every user_id table in the database, and with all migrations every schema table", () => {
    const checked = models.map((m) => m.name).sort();
    // Every user_id table that exists is checked, in either mode.
    expect(checked).toEqual(dbUserTables);
    if (!evidenceMode) {
      // With all migrations, the database holds exactly the schema's user tables, at full shape.
      expect(dbUserTables).toEqual(schemaModels.map((m) => m.name).sort());
      expect(models).toBe(schemaModels);
      for (const m of schemaModels)
        for (const c of m.columns)
          expect(
            dbColumns.get(m.name)?.has(c.name),
            `${m.name}.${c.name} exists`,
          ).toBe(true);
    }
  });

  it("enumerates the schema's user tables, parents first", () => {
    expect(models.length).toBeGreaterThan(0);
    for (const m of models)
      for (const fk of m.fks) {
        const parent = models.findIndex((p) => p.name === fk.table);
        if (parent >= 0 && fk.table !== m.name)
          expect(parent).toBeLessThan(models.indexOf(m));
      }
  });

  it("under A as inkwise_app, no repository method or raw query reaches B's rows", async () => {
    const counts = fc.record(
      Object.fromEntries(
        models
          .filter((m) => !m.singleton)
          .map((m) => [m.name, fc.nat({ max: 3 })]),
      ),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          seed: fc.integer(),
          a: counts,
          b: counts,
          nulls: fc.nat({ max: 2 }),
        }),
        async ({ seed, a, b, nulls }) => {
          const rnd = prng(seed);
          const A = await newOwner();
          const B = await newOwner();
          for (const m of models) {
            if (m.singleton) continue;
            for (let i = 0; i < (a[m.name] ?? 0); i++)
              await insertRow(m, A, rnd);
            for (let i = 0; i < (b[m.name] ?? 0); i++)
              await insertRow(m, B, rnd);
            if (m.userIdNullable)
              for (let i = 0; i < nulls; i++) await insertRow(m, null, rnd);
          }
          const theirs = uuidsOf(B);
          const before = await snapshot(B.id);

          // 1. Every UserRepo method, under A as inkwise_app, surfaces none of B's ids.
          await t.exec("set role inkwise_app");
          try {
            for (const [repoName, methods] of Object.entries(probes)) {
              if (probeUnavailable(repoName as keyof UserRepo)) continue;
              for (const [method, probe] of Object.entries(
                methods as Record<string, Probe>,
              )) {
                const leaked = (await probe(A, B)).filter((id) =>
                  theirs.has(id),
                );
                expect(
                  leaked,
                  `${repoName}.${method} returned B's ids`,
                ).toEqual([]);
              }
            }
          } finally {
            await t.exec("reset role");
          }
          expect(
            await snapshot(B.id),
            "a repository method changed B's rows",
          ).toEqual(before);

          for (const m of models) {
            const table = q(m.name);

            // 2. Raw select * with no user_id filter under app.user_id = A: exactly A's rows,
            //    never B's and never a null-user row (usage_event, Requirement 6.9).
            const seen = await asApp(
              A.id,
              async () => (await t.query<Row>(`select * from ${table}`)).rows,
            );
            expect(
              seen.filter((r) => r.user_id !== A.id),
              `${m.name}: raw select leaked rows`,
            ).toEqual([]);
            expect(seen.length, `${m.name}: A sees all of its own rows`).toBe(
              A.rows.get(m.name)!.length,
            );

            // 3. Raw update and delete of every row under A leave B's rows untouched.
            await asApp(A.id, async () => {
              await writeAllowingRlsRefusal(
                `update ${table} set user_id = user_id`,
              );
              await writeAllowingRlsRefusal(`delete from ${table}`);
              await t.exec("reset role");
              expect(
                await snapshot(B.id),
                `${m.name}: raw write under A changed B's rows`,
              ).toEqual(before);
            });

            // 4. No app.user_id: zero rows, and an insert is refused by RLS.
            const probeRow = await genRow(m, A, rnd);
            const [insert, params] = insertSql(m, probeRow);
            await asApp(null, async () => {
              const { rows } = await t.query(`select * from ${table}`);
              expect(
                rows,
                `${m.name}: rows visible with no app.user_id`,
              ).toEqual([]);
              await expect(
                t.query(insert, params),
                `${m.name}: insert with no app.user_id`,
              ).rejects.toMatchObject({
                code: RLS_VIOLATION,
              });
            });

            // Control: the same raw select as the owner, without SET ROLE, does return B's rows.
            const owner = (await t.query<Row>(`select * from ${table}`)).rows;
            const bRows = owner.filter((r) => r.user_id === B.id);
            expect(bRows.length, `${m.name}: control sees B's rows`).toBe(
              B.rows.get(m.name)!.length,
            );
            if (m.userIdNullable)
              expect(
                owner.filter((r) => r.user_id === null).length,
              ).toBeGreaterThanOrEqual(nulls > 0 ? 1 : 0);
          }
          // B always owns its user, workspace and key rows, so the control is never vacuous.
          expect([...B.rows.values()].some((rows) => rows.length > 0)).toBe(
            true,
          );
        },
      ),
      { numRuns: 100 },
    );
  }, 900_000);
});
