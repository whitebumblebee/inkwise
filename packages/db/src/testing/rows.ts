import { randomBytes } from "node:crypto";
import { encrypt, type KeyWrapper } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.ts";
import { insertUser, type FixtureUser } from "./fixtures.ts";
import type { TestPg } from "./pg.ts";

// Test-only: builds arbitrary rows for every Drizzle table with a user_id column, so the
// property tests over "every User_Data_Table" (isolation, account deletion) cover a new
// table without a change. Inserts run as the connection's current role (the owner in setup).

export type Row = Record<string, unknown>;
export interface Fk {
  column: string;
  table: string;
  foreignColumn: string;
}
export interface TableModel {
  name: string;
  columns: PgColumn[];
  fks: Fk[];
  /** One row per user (the user row itself, or user_id is unique): no extra rows generated. */
  singleton: boolean;
  userIdNullable: boolean;
}

/** Every Drizzle table with a user_id column, parents before children. Later tables join automatically. */
export function userTableModels(): TableModel[] {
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

/** Quotes an identifier; identifiers come from the schema, never from input. */
export const q = (ident: string) => `"${ident.replaceAll('"', '""')}"`;

/** Small seeded PRNG so a fast-check seed reproduces every generated value. */
export function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Owner {
  user: FixtureUser;
  id: string;
  /** Every row the owner has, per table, as inserted (or read back after insertUser). */
  rows: Map<string, Row[]>;
}

export function insertSql(model: TableModel, row: Row): [string, unknown[]] {
  const keys = Object.keys(row);
  return [
    `insert into ${q(model.name)} (${keys.map(q).join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    keys.map((k) => row[k]),
  ];
}

export interface RowFactory {
  /** A row for `model` owned by `owner` (null: no user, where user_id is nullable); parents it needs are inserted. */
  genRow(
    model: TableModel,
    owner: Owner | null,
    rnd: () => number,
  ): Promise<Row>;
  insertRow(
    model: TableModel,
    owner: Owner | null,
    rnd: () => number,
  ): Promise<Row>;
  /** A new user (user, user_key, Personal workspace) with its rows read back. */
  newOwner(): Promise<Owner>;
  /** Every row of `userId` in every model's table, as the current role sees it, in a stable form. */
  snapshot(userId: string): Promise<Record<string, string[]>>;
  /** Rows inserted with a null user_id, per table. */
  nullRows: Map<string, Row[]>;
  /** A fresh integer, for seeds and distinct values. */
  nextSeq(): number;
}

/**
 * `conn` and `models` are read on every call, so a test may create the connection in
 * beforeAll and narrow the models after migrating (evidence mode).
 */
export function rowFactory(
  conn: () => TestPg,
  wrapper: KeyWrapper,
  models: () => TableModel[],
): RowFactory {
  let intSeq = 0;
  const nullRows = new Map<string, Row[]>();
  const modelOf = (name: string) => models().find((m) => m.name === name);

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
            throw new Error(
              `${model.name}.${col.name}: _enc column needs an id`,
            );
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
      `row generator: no generator for ${model.name}.${col.name} (${col.columnType} ${col.getSQLType()})`,
    );
  }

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
            throw new Error(
              `${model.name}.${col.name}: no parent row available`,
            );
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

  async function insertRow(
    model: TableModel,
    owner: Owner | null,
    rnd: () => number,
  ): Promise<Row> {
    const [text, params] = insertSql(model, await genRow(model, owner, rnd));
    const { rows } = await conn().query<Row>(text, params);
    const target = owner ? owner.rows : nullRows;
    target.set(model.name, [...(target.get(model.name) ?? []), rows[0]!]);
    return rows[0]!;
  }

  async function newOwner(): Promise<Owner> {
    const t = conn();
    const user = await insertUser(t, wrapper, `${uuidv7()}@example.com`);
    const rows = new Map<string, Row[]>();
    for (const m of models()) {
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

  async function snapshot(userId: string): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const m of models()) {
      const { rows } = await conn().query<{ j: unknown }>(
        `select to_jsonb(x) as j from ${q(m.name)} x where user_id = $1`,
        [userId],
      );
      out[m.name] = rows.map((r) => JSON.stringify(r.j)).sort();
    }
    return out;
  }

  return {
    genRow,
    insertRow,
    newOwner,
    snapshot,
    nullRows,
    nextSeq: () => ++intSeq,
  };
}
