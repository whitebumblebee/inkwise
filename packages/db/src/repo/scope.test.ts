import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  insertDocument,
  insertUser,
  type FixtureUser,
} from "../testing/fixtures.ts";
import { filesMatching, schemaTableImports } from "../testing/boundaries.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { createDb, withSystem, type Database } from "./scope.ts";

// Requirement 6.1: forUser sets app.user_id with set_config(..., true) inside its own
// transaction. PGlite is a single connection, so every transaction below runs on the same
// connection, which is what PgBouncer transaction mode does to a pooled server connection.
let client: PGlite;
let database: Database;
let a: FixtureUser;
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  a = await insertUser(client, wrapper, "a@example.com");
  await insertDocument(client, a, "A's draft", "2026-11-01T00:00:00Z");
  await client.exec("set role inkwise_app");
}, 60_000);

afterAll(async () => {
  await client.close();
});

const setting = async (name: string) =>
  (
    await client.query<{ v: string | null }>(
      `select current_setting($1, true) as v`,
      [name],
    )
  ).rows[0]?.v ?? null;

describe("forUser", () => {
  it("sets app.user_id for its own transaction only; the next transaction on the connection sees none", async () => {
    const db = createDb(database, { wrapper });
    const page = await db.forUser(a.userId, (repo) => repo.documents.list());
    expect(page.items.map((d) => d.title)).toEqual(["A's draft"]);

    // A second transaction on the same connection: no app.user_id, so RLS returns nothing.
    expect(["", null]).toContain(await setting("app.user_id"));
    await client.exec("begin");
    try {
      expect(["", null]).toContain(await setting("app.user_id"));
      const { rows } = await client.query(`select id from document`);
      expect(rows).toEqual([]);
    } finally {
      await client.exec("rollback");
    }
  });

  it("clears app.user_id when the callback throws (the transaction rolls back)", async () => {
    const db = createDb(database, { wrapper });
    await expect(
      db.forUser(a.userId, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(["", null]).toContain(await setting("app.user_id"));
  });

  it("rejects a user id that is not a UUID before touching the database", async () => {
    const db = createDb(database, { wrapper });
    await expect(
      db.forUser("not-a-uuid", (repo) => repo.documents.list()),
    ).rejects.toThrow("userId must be a UUID");
  });
});

describe("withSystem", () => {
  it("sets app.system for its own transaction only", async () => {
    const inside = await withSystem(database, "usage", async (tx) => {
      const r = await tx.execute<{ v: string }>(
        sql`select current_setting('app.system', true) as v`,
      );
      return (r as unknown as { rows: { v: string }[] }).rows[0]?.v;
    });
    expect(inside).toBe("usage");
    expect(["", null]).toContain(await setting("app.system"));
  });
});

// Requirement 6.8: queries live only in the repository. Both checks scan every source folder
// of the monorepo, and each is also run on a violating fixture to prove it can fail.
const ROOT = resolve(import.meta.dirname, "../../../..");
const TOPS = [
  "apps",
  "packages",
  "scripts",
  "evals",
  "prompts",
  "eslint-rules",
];

const SYSTEM_SCOPE = /withSystem|app\.system/;
const SYSTEM_SCOPE_ALLOWED = new Set([
  "packages/db/src/repo/scope.ts",
  "packages/db/src/repo/scope.test.ts",
  "packages/db/src/repo/auth.ts",
  "packages/db/src/repo/budget.ts",
  "packages/db/src/repo/usage.ts",
  // The policy definitions read the setting; they are schema, not queries.
  "packages/db/src/schema/rls.ts",
  // The migration test sets the setting to prove the verification_token policy itself.
  "packages/db/src/migrations.rls.test.ts",
]);
const systemScopeAllowed = (rel: string) => SYSTEM_SCOPE_ALLOWED.has(rel);

// Outside src/repo, only these may import the table definitions; none of them serves a
// request. Apps, scripts and evals are never on this list.
const SCHEMA_IMPORT_ALLOWED_DIRS = [
  "packages/db/src/repo/", // the repository itself
  "packages/db/src/schema/", // table definitions import each other; catalog tests read them
  "packages/db/src/seed/", // the seed script writes seed rows as the owner role (structure steering)
  "packages/db/src/testing/", // test harness: a Drizzle instance needs the schema
];
const SCHEMA_IMPORT_ALLOWED_FILES = new Set([
  "packages/db/src/index.ts", // re-exports the namespace; consumers are blocked by lint and this scan
  "packages/db/src/docs.ts", // generates docs/data-model.md from the definitions
  "packages/db/src/docs.test.ts",
  "packages/db/src/migrations.rls.test.ts", // checks every table has its policies
  "packages/db/src/registry-sync.ts", // owner-role writes to the global rule and genre_pack tables (no user data)
  "packages/db/drizzle.config.ts", // drizzle-kit reads the schema to generate migrations
]);
const schemaImportAllowed = (rel: string) =>
  SCHEMA_IMPORT_ALLOWED_FILES.has(rel) ||
  SCHEMA_IMPORT_ALLOWED_DIRS.some((d) => rel.startsWith(d));

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "repo-boundary-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

describe("app.system stays inside the repository", () => {
  it("withSystem and app.system appear only in scope.ts and the auth, budget and usage repositories", () => {
    expect(filesMatching(ROOT, TOPS, SYSTEM_SCOPE, systemScopeAllowed)).toEqual(
      [],
    );
  });

  it("flags system scope used anywhere else, in a violating fixture", () => {
    const dir = fixture({
      "packages/db/src/repo/scope.ts": "export async function withSystem() {}",
      "packages/db/src/repo/budget.ts": 'withSystem(db, "budget", f);',
      "packages/db/src/repo/documents.ts":
        "sql`select set_config('app.system', 'usage', true)`;",
      "apps/web/src/server/report.ts":
        'import { withSystem } from "@inkwise/db/src/repo/scope.ts";',
      "scripts/backfill.mjs": "await withSystem(db, 'auth', run);",
      "apps/web/src/server/fine.ts": 'import { createDb } from "@inkwise/db";',
    });
    try {
      expect(
        filesMatching(dir, TOPS, SYSTEM_SCOPE, systemScopeAllowed),
      ).toEqual([
        "apps/web/src/server/report.ts",
        "packages/db/src/repo/documents.ts",
        "scripts/backfill.mjs",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("schema tables are imported only inside the repository", () => {
  it("no code outside packages/db/src/repo (and the listed db internals) imports a schema table", () => {
    expect(schemaTableImports(ROOT, TOPS, schemaImportAllowed)).toEqual([]);
  });

  it("flags every way of reaching a table from outside the repository, in a violating fixture", () => {
    const dir = fixture({
      "packages/db/src/schema/index.ts": 'export * from "./writing.ts";',
      "packages/db/src/repo/books.ts":
        'import { book } from "../schema/index.ts";',
      "packages/db/src/client.ts":
        'import { document } from "./schema/writing.ts";',
      "apps/web/src/server/a.ts":
        'import { document } from "@inkwise/db/schema";',
      "apps/web/src/server/b.ts": [
        "import {",
        "  createDb,",
        "  schema as tables,",
        '} from "@inkwise/db";',
      ].join("\n"),
      "apps/jobs/src/c.ts": 'import * as db from "@inkwise/db";',
      "apps/sync/src/d.ts":
        'const { revision } = await import("@inkwise/db/schema/writing");',
      "scripts/e.mjs":
        'export { user } from "../packages/db/src/schema/identity.ts";',
      "evals/src/f.ts":
        'import type { usageEvent } from "../../packages/db/src/schema";',
      "apps/web/src/server/fine.ts": [
        'import { createDb, type Db } from "@inkwise/db";',
        'import { Category } from "@inkwise/core/rubric";',
        'import { docSchema } from "./schema.ts";',
      ].join("\n"),
    });
    try {
      expect(schemaTableImports(dir, TOPS, schemaImportAllowed)).toEqual([
        "apps/jobs/src/c.ts: @inkwise/db",
        "apps/sync/src/d.ts: @inkwise/db/schema/writing",
        "apps/web/src/server/a.ts: @inkwise/db/schema",
        "apps/web/src/server/b.ts: @inkwise/db",
        "evals/src/f.ts: ../../packages/db/src/schema",
        "packages/db/src/client.ts: ./schema/writing.ts",
        "scripts/e.mjs: ../packages/db/src/schema/identity.ts",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
