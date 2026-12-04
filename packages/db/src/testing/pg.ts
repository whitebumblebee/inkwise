import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "../schema/index.ts";
import type { Database } from "../repo/scope.ts";
import { migrationsFolder } from "./pglite.ts";

/** One SQL connection a test can drive directly: PGlite or a single pg.Client. */
export interface SqlClient {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export interface TestPg extends SqlClient {
  kind: "pglite" | "postgres";
  /** Runs one or more statements with no parameters (BEGIN, SET LOCAL ROLE, ...). */
  exec(text: string): Promise<void>;
  /** Drizzle on the same single connection, so SET ROLE applies to it too. */
  db: Database;
  /** Postgres only: the throwaway database's URL, so a test can open a pool on it. */
  url?: string;
  close(): Promise<void>;
}

/**
 * Test-only: a fresh, fully migrated Postgres. PGlite (in-process) by default; when
 * `DATABASE_URL_TEST` is set, a throwaway database created on that server and dropped on
 * close. Both use one connection, owned by a superuser (setup bypasses RLS); tests switch
 * to `inkwise_app` with SET ROLE / SET LOCAL ROLE so row-level security really applies.
 */
export async function testPg(
  opts: {
    migrationsFolder?: string;
    env?: { DATABASE_URL_TEST?: string };
  } = {},
): Promise<TestPg> {
  const folder = opts.migrationsFolder ?? migrationsFolder;
  const url = (opts.env ?? process.env).DATABASE_URL_TEST;
  if (!url) {
    const client = new PGlite();
    const db = drizzlePglite({ client, schema });
    await migratePglite(db, { migrationsFolder: folder });
    return {
      kind: "pglite",
      query: async <T>(text: string, params?: unknown[]) => ({
        rows: (await client.query<T>(text, params)).rows,
      }),
      exec: async (text) => {
        await client.exec(text);
      },
      db: db as unknown as Database,
      close: () => client.close(),
    };
  }

  // The name is generated here, never from input, so it is safe to interpolate.
  const name = `inkwise_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const target = new URL(url);
  target.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: target.toString() });
  try {
    await client.connect();
    const db = drizzlePg({ client, schema });
    await migratePg(db, { migrationsFolder: folder });
    return {
      kind: "postgres",
      query: async <T>(text: string, params?: unknown[]) => ({
        rows: (await client.query(text, params)).rows as T[],
      }),
      exec: async (text) => {
        await client.query(text);
      },
      db: db as unknown as Database,
      url: target.toString(),
      close: async () => {
        await client.end();
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      },
    };
  } catch (error) {
    await client.end().catch(() => undefined);
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
    throw error;
  }
}
