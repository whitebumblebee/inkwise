import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../schema/index.ts";

/**
 * Test-only helpers: real Postgres in-process (PGlite) with the real migrations. The
 * PGlite session user is a superuser (the owner); tests switch to `inkwise_app` with
 * SET ROLE so row-level security really applies.
 */
export const migrationsFolder = resolve(import.meta.dirname, "../../drizzle");

/** A copy of the migrations folder holding only the first `n` journal entries. */
export function migrationsUpTo(n: number): string {
  const dir = mkdtempSync(join(tmpdir(), "inkwise-migrations-"));
  cpSync(migrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: unknown[];
  };
  journal.entries = journal.entries.slice(0, n);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

/** Drizzle (with the schema) on an existing PGlite client, migrated or not. */
export function pgliteDb(client: PGlite) {
  return drizzle({ client, schema });
}

/** A fresh PGlite database with every migration applied, and a Drizzle handle on it. */
export async function migratedPglite(folder = migrationsFolder) {
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: folder });
  return { client, db };
}
