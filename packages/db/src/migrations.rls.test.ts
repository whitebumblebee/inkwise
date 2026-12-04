import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "./schema/index.ts";
import { migrationsFolder, migrationsUpTo } from "./testing/pglite.ts";

// Real Postgres in-process (PGlite) with the real migrations (spec 01, Requirements 5.10, 6.2,
// 6.3, 6.6). The same checks run against migration 0000 alone, where they must fail.

/** Every Drizzle table with a user_id column. A table added later is covered automatically. */
const userTables = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t))
  .filter((c) => c.columns.some((col) => col.name === "user_id"))
  .map((c) => c.name)
  .sort();
const TABLES_IN_0000 = [
  "book",
  "document",
  "revision",
  "usage_event",
  "user",
  "user_key",
  "workspace",
];
/** User tables added by task 2.1 (spec 01 design, Data Models "New tables"). */
const TABLES_ADDED_IN_2_1 = [
  "account",
  "ai_spend_day",
  "ai_spend_reservation",
  "session",
  "skill_state",
  "suggestion",
  "writer_profile",
];
/** Journal position of the custom FORCE + REVOKE migration for the task 2.1 tables. */
function journalIndexOf(tagSuffix: string): number {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const entry = journal.entries.find((e) => e.tag.endsWith(tagSuffix));
  if (!entry) throw new Error(`no migration whose tag ends in ${tagSuffix}`);
  return entry.idx;
}
/** Lists every way the database falls short of the RLS and role rules. Empty means compliant. */
async function rlsProblems(client: PGlite): Promise<string[]> {
  const problems: string[] = [];
  const { rows: tables } = await client.query<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
  }>(
    `select c.relname, c.relrowsecurity, c.relforcerowsecurity
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from pg_attribute a
                     where a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped)
      order by c.relname`,
  );
  const dbTables = tables.map((t) => t.relname);
  if (JSON.stringify(dbTables) !== JSON.stringify(userTables)) {
    problems.push(
      `tables with user_id differ: schema ${userTables.join(",")} db ${dbTables.join(",")}`,
    );
  }
  for (const t of tables) {
    if (!t.relrowsecurity)
      problems.push(`${t.relname}: row level security not enabled`);
    if (!t.relforcerowsecurity)
      problems.push(`${t.relname}: row level security not forced`);
  }
  const { rows: roles } = await client.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    owns_tables: boolean;
  }>(
    `select r.rolsuper, r.rolbypassrls,
            exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname = 'public' and c.relowner = r.oid) as owns_tables
       from pg_roles r where r.rolname = 'inkwise_app'`,
  );
  const role = roles[0];
  if (!role) {
    problems.push("role inkwise_app does not exist");
  } else {
    if (role.rolsuper) problems.push("inkwise_app is a superuser");
    if (role.rolbypassrls) problems.push("inkwise_app has BYPASSRLS");
    if (role.owns_tables) problems.push("inkwise_app owns a table");
  }
  return problems;
}
describe("migrations: row level security and the inkwise_app role", () => {
  const client = new PGlite();
  beforeAll(async () => {
    await migrate(drizzle({ client }), { migrationsFolder });
  }, 60_000);
  afterAll(async () => {
    await client.close();
  });
  it("finds the schema's user tables (guards against an empty enumeration)", () => {
    expect(userTables).toEqual([
      "account",
      "ai_spend_day",
      "ai_spend_reservation",
      "book",
      "document",
      "revision",
      "session",
      "skill_state",
      "suggestion",
      "usage_event",
      "user",
      "user_key",
      "workspace",
      "writer_profile",
    ]);
  });
  it("after every migration, RLS is enabled and forced on every user table and the role is safe", async () => {
    expect(await rlsProblems(client)).toEqual([]);
  });
  it("grants inkwise_app data access but no TRUNCATE and nothing on schema drizzle", async () => {
    const { rows } = await client.query<{
      crud: boolean;
      truncate: boolean;
      drizzle: boolean;
    }>(
      `select has_table_privilege('inkwise_app', 'public.document', 'SELECT,INSERT,UPDATE,DELETE') as crud,
              has_table_privilege('inkwise_app', 'public.document', 'TRUNCATE') as truncate,
              has_schema_privilege('inkwise_app', 'drizzle', 'USAGE') as drizzle`,
    );
    expect(rows[0]).toEqual({ crud: true, truncate: false, drizzle: false });
  });
  it("as inkwise_app with no app.user_id, reads see no rows and writes fail WITH CHECK", async () => {
    const id = "0190f5a0-0000-7000-8000-000000000001";
    await client.query(
      `insert into "user" (id, user_id, email) values ($1, $1, 'a@example.com')`,
      [id],
    );
    await client.exec("begin; set local role inkwise_app;");
    try {
      const { rows } = await client.query(`select id from "user"`);
      expect(rows).toEqual([]);
      await expect(
        client.query(`insert into workspace (id, user_id) values ($1, $1)`, [
          "0190f5a0-0000-7000-8000-000000000002",
        ]),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.exec("rollback;");
    }
  });
  it("on migration 0000 alone, the same checks report every user table and the missing role", async () => {
    const only0000 = new PGlite();
    const dir = migrationsUpTo(1);
    try {
      await migrate(drizzle({ client: only0000 }), { migrationsFolder: dir });
      const problems = await rlsProblems(only0000);
      // The user tables that migration 0000 creates; later tables don't exist there yet.
      for (const table of TABLES_IN_0000) {
        expect(problems).toContain(`${table}: row level security not enabled`);
        expect(problems).toContain(`${table}: row level security not forced`);
      }
      expect(problems).toContain("role inkwise_app does not exist");
    } finally {
      await only0000.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // Task 2.1: migration 0002's default privileges give inkwise_app full CRUD on every new
  // table, so the registry, app_meta and writer_profile limits come only from the REVOKEs.
  const privileges = async (db: PGlite, table: string) => {
    const { rows } = await db.query<
      Record<"select" | "insert" | "update" | "delete", boolean>
    >(
      `select has_table_privilege('inkwise_app', $1, 'SELECT') as select,
              has_table_privilege('inkwise_app', $1, 'INSERT') as insert,
              has_table_privilege('inkwise_app', $1, 'UPDATE') as update,
              has_table_privilege('inkwise_app', $1, 'DELETE') as delete`,
      [`public.${table}`],
    );
    return rows[0];
  };

  it("inkwise_app may only read rule, genre_pack and app_meta, and may not update writer_profile", async () => {
    const readOnly = {
      select: true,
      insert: false,
      update: false,
      delete: false,
    };
    expect(await privileges(client, "rule")).toEqual(readOnly);
    expect(await privileges(client, "genre_pack")).toEqual(readOnly);
    expect(await privileges(client, "app_meta")).toEqual(readOnly);
    expect(await privileges(client, "writer_profile")).toEqual({
      select: true,
      insert: true,
      update: false,
      delete: true,
    });
    // The other new user tables keep full CRUD (RLS limits the rows).
    for (const table of TABLES_ADDED_IN_2_1.filter(
      (t) => t !== "writer_profile",
    )) {
      expect(await privileges(client, table), table).toEqual({
        select: true,
        insert: true,
        update: true,
        delete: true,
      });
    }
  });

  it("as inkwise_app, app_meta is readable and every write to the registry and app_meta is refused", async () => {
    await client.query(
      `insert into app_meta (key, value) values ('env', 'local') on conflict (key) do nothing`,
    );
    const attempts: [string, unknown[]][] = [
      [`insert into app_meta (key, value) values ('other', 'x')`, []],
      [`update app_meta set value = 'production'`, []],
      [`delete from app_meta`, []],
      [
        `insert into rule (id, rule_id, rubric_version, content_hash, body, retired)
         values ('0190f5a0-0000-7000-8000-0000000000a1', 'r', 1, 'h', '{}', false)`,
        [],
      ],
      [`update rule set retired = true`, []],
      [`delete from rule`, []],
      [
        `insert into genre_pack (id, genre, version, content_hash, body)
         values ('0190f5a0-0000-7000-8000-0000000000a2', 'blog', 1, 'h', '{}')`,
        [],
      ],
      [`update genre_pack set version = 2`, []],
      [`delete from genre_pack`, []],
      [`update writer_profile set version = version`, []],
    ];
    await client.exec("begin; set local role inkwise_app;");
    try {
      const { rows } = await client.query<{ value: string }>(
        `select value from app_meta where key = 'env'`,
      );
      expect(rows).toEqual([{ value: "local" }]);
      for (const [text, params] of attempts) {
        await client.exec("savepoint s");
        await expect(client.query(text, params), text).rejects.toThrow(
          /permission denied/,
        );
        await client.exec("rollback to savepoint s");
      }
    } finally {
      await client.exec("rollback;");
    }
  });

  it("verification_token has forced RLS and only the auth system purpose reaches it", async () => {
    const { rows } = await client.query<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `select relrowsecurity, relforcerowsecurity from pg_class
        where oid = 'public.verification_token'::regclass`,
    );
    expect(rows[0]).toEqual({
      relrowsecurity: true,
      relforcerowsecurity: true,
    });
    await client.exec("begin; set local role inkwise_app;");
    try {
      await client.exec("savepoint s");
      await expect(
        client.query(
          `insert into verification_token (identifier, token, expires) values ('a@example.com', 't', now())`,
        ),
      ).rejects.toThrow(/row-level security/);
      await client.exec("rollback to savepoint s");
      await client.query(`select set_config('app.system', 'auth', true)`);
      await client.query(
        `insert into verification_token (identifier, token, expires) values ('a@example.com', 't', now())`,
      );
      const seen = await client.query(
        `select identifier from verification_token`,
      );
      expect(seen.rows).toEqual([{ identifier: "a@example.com" }]);
    } finally {
      await client.exec("rollback;");
    }
  });

  it("before the task 2.1 FORCE migration, the new tables are not forced and the registry is writable", async () => {
    const before = new PGlite();
    const dir = migrationsUpTo(journalIndexOf("_force_rls_new_tables"));
    try {
      await migrate(drizzle({ client: before }), { migrationsFolder: dir });
      const problems = await rlsProblems(before);
      for (const table of TABLES_ADDED_IN_2_1) {
        expect(problems).toContain(`${table}: row level security not forced`);
      }
      for (const table of TABLES_IN_0000) {
        expect(problems).not.toContain(
          `${table}: row level security not forced`,
        );
      }
      expect((await privileges(before, "rule"))?.insert).toBe(true);
      expect((await privileges(before, "app_meta"))?.update).toBe(true);
      expect((await privileges(before, "writer_profile"))?.update).toBe(true);
    } finally {
      await before.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
