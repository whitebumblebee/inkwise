import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { encrypt, LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../schema/index.ts";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { testPg, type TestPg } from "../testing/pg.ts";
import { migrationsUpTo } from "../testing/pglite.ts";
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

type Row = Record<string, unknown>;
interface Fk {
  column: string;
  table: string;
  foreignColumn: string;
}
interface TableModel {
  name: string;
  columns: PgColumn[];
  fks: Fk[];
  /** One row per user (the user row itself, or user_id is unique): no extra rows generated. */
  singleton: boolean;
  userIdNullable: boolean;
}

/** Every Drizzle table with a user_id column, parents before children. Later tables join automatically. */
function userTableModels(): TableModel[] {
  const configs = (Object.values(schema) as unknown[])
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => getTableConfig(t))
    .filter((c) => c.columns.some((col) => col.name === "user_id"));
  const fksOf = (c: (typeof configs)[number]): Fk[] =>
    c.foreignKeys.flatMap((fk) => {
      const ref = fk.reference();
      return ref.columns.map((col, i) => ({
        column: col.name,
        table: getTableConfig(ref.foreignTable).name,
        foreignColumn: ref.foreignColumns[i]!.name,
      }));
    });
  const all = configs.map((c) => ({ c, fks: fksOf(c) }));
  const models: TableModel[] = all.map(({ c, fks }) => {
    const userId = c.columns.find((col) => col.name === "user_id")!;
    const onlyUserId = (cols: { name: string }[]) =>
      cols.length === 1 && cols[0]!.name === "user_id";
    const isUserTable = all.some((o) =>
      o.fks.some((f) => f.column === "user_id" && f.table === c.name),
    );
    const singleton =
      isUserTable ||
      userId.primary ||
      userId.isUnique ||
      c.indexes.some(
        (i) =>
          i.config.unique && onlyUserId(i.config.columns as { name: string }[]),
      ) ||
      c.uniqueConstraints.some((u) => onlyUserId(u.columns)) ||
      c.primaryKeys.some((p) => onlyUserId(p.columns));
    return {
      name: c.name,
      columns: c.columns,
      fks,
      singleton,
      userIdNullable: !userId.notNull,
    };
  });
  // Topological order on foreign keys (self-references ignored).
  const ordered: TableModel[] = [];
  const visit = (m: TableModel, path: Set<string>) => {
    if (ordered.includes(m)) return;
    if (path.has(m.name))
      throw new Error(`foreign-key cycle through ${m.name}`);
    path.add(m.name);
    for (const fk of m.fks) {
      const parent = models.find((p) => p.name === fk.table);
      if (parent && parent !== m) visit(parent, path);
    }
    path.delete(m.name);
    ordered.push(m);
  };
  for (const m of models) visit(m, new Set());
  return ordered;
}

const models = userTableModels();
const modelOf = (name: string) => models.find((m) => m.name === name);
const q = (ident: string) => `"${ident.replaceAll('"', '""')}"`; // identifiers come from the schema

/** Small seeded PRNG so a fast-check seed reproduces every generated value. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Owner {
  user: FixtureUser;
  id: string;
  rows: Map<string, Row[]>;
}

let t: TestPg;
let db: Db;
let migrationsDir: string | undefined;
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const upTo = process.env.INKWISE_ISOLATION_MIGRATIONS;
  migrationsDir = upTo ? migrationsUpTo(Number(upTo)) : undefined;
  t = await testPg(migrationsDir ? { migrationsFolder: migrationsDir } : {});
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

let intSeq = 0;
/** A value for one column, by its Drizzle column type. A new type must be added here on purpose. */
function valueFor(
  model: TableModel,
  col: PgColumn,
  row: Row,
  owner: Owner | null,
  rnd: () => number,
): unknown {
  switch (col.columnType) {
    case "PgUUID":
      return uuidv7();
    case "PgText":
      return `${col.name}-${uuidv7()}`;
    case "PgInteger":
    case "PgBigInt53":
      // Distinct and >= 1, so unique keys (writer_profile.version) and checks
      // (suggestion.occurrence >= 1, non-negative micros) never reject a generated row.
      return ++intSeq + Math.floor(rnd() * 1000) * 1_000_000;
    case "PgBoolean":
      return rnd() < 0.5;
    case "PgTimestamp":
      return new Date(
        Date.UTC(2026, 0, 1) + Math.floor(rnd() * 3e10),
      ).toISOString();
    case "PgDateString":
      return new Date(Date.UTC(2026, 0, 1) + Math.floor(rnd() * 3e10))
        .toISOString()
        .slice(0, 10);
    case "PgJsonb":
      return JSON.stringify({ n: Math.floor(rnd() * 1000) });
    case "PgArray":
      if (col.getSQLType() === "text[]") return [`${col.name}-${uuidv7()}`];
      break;
    case "PgEnumColumn": {
      const values = (col as PgColumn & { enumValues: string[] }).enumValues;
      return values[Math.floor(rnd() * values.length)];
    }
    case "PgCustomColumn":
      if (col.getSQLType() === "bytea") {
        if (!col.name.endsWith("_enc") || !owner) return randomBytes(16);
        const rowId = row.id;
        if (typeof rowId !== "string")
          throw new Error(`${model.name}.${col.name}: _enc column needs an id`);
        return encrypt(owner.user.dek, `text of ${model.name}.${col.name}`, {
          userId: owner.id,
          table: model.name,
          column: col.name,
          rowId,
        });
      }
      break;
  }
  throw new Error(
    `isolation test: no generator for ${model.name}.${col.name} (${col.columnType} ${col.getSQLType()})`,
  );
}

/**
 * A row for `model` owned by `owner` (null: a row with no user, where user_id is nullable).
 * Required parents the owner lacks are inserted first, as the owner of the database.
 */
async function genRow(
  model: TableModel,
  owner: Owner | null,
  rnd: () => number,
): Promise<Row> {
  const row: Row = {};
  const cols = [...model.columns].sort(
    (x, y) => Number(y.primary) - Number(x.primary),
  );
  for (const col of cols) {
    if (col.name === "user_id") {
      row.user_id = owner?.id ?? null;
      continue;
    }
    const fk = model.fks.find((f) => f.column === col.name);
    if (fk) {
      let parents = owner?.rows.get(fk.table) ?? [];
      if (!col.notNull && (parents.length === 0 || rnd() < 0.3)) {
        row[col.name] = null;
        continue;
      }
      if (parents.length === 0) {
        const parent = modelOf(fk.table);
        if (!owner || !parent)
          throw new Error(`${model.name}.${col.name}: no parent row available`);
        parents = [await insertRow(parent, owner, rnd)];
      }
      row[col.name] =
        parents[Math.floor(rnd() * parents.length)]![fk.foreignColumn];
      continue;
    }
    if (!col.primary && col.hasDefault && rnd() < 0.5) continue;
    if (!col.notNull && rnd() < 0.3) {
      row[col.name] = null;
      continue;
    }
    row[col.name] = valueFor(model, col, row, owner, rnd);
  }
  return row;
}

function insertSql(model: TableModel, row: Row): [string, unknown[]] {
  const keys = Object.keys(row);
  return [
    `insert into ${q(model.name)} (${keys.map(q).join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    keys.map((k) => row[k]),
  ];
}

const nullRows = new Map<string, Row[]>();

async function insertRow(
  model: TableModel,
  owner: Owner | null,
  rnd: () => number,
): Promise<Row> {
  const [text, params] = insertSql(model, await genRow(model, owner, rnd));
  const { rows } = await t.query<Row>(text, params);
  const target = owner ? owner.rows : nullRows;
  target.set(model.name, [...(target.get(model.name) ?? []), rows[0]!]);
  return rows[0]!;
}

async function newOwner(): Promise<Owner> {
  const user = await insertUser(t, wrapper, `${uuidv7()}@example.com`);
  const rows = new Map<string, Row[]>();
  for (const m of models) {
    rows.set(
      m.name,
      (
        await t.query<Row>(`select * from ${q(m.name)} where user_id = $1`, [
          user.userId,
        ])
      ).rows,
    );
  }
  return { user, id: user.userId, rows };
}

/** Every row the owner has in every user table, as the current role sees it, in a stable form. */
async function snapshot(userId: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const m of models) {
    const { rows } = await t.query<{ j: unknown }>(
      `select to_jsonb(x) as j from ${q(m.name)} x where user_id = $1`,
      [userId],
    );
    out[m.name] = rows.map((r) => JSON.stringify(r.j)).sort();
  }
  return out;
}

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
};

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
            for (const [repoName, methods] of Object.entries(probes))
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
