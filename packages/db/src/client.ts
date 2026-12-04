import pg from "pg";

/**
 * The runtime connection (spec 01 design §1). Web, sync and jobs connect with the
 * `inkwise_app` role through Neon's pooled host (PgBouncer, transaction mode), so no
 * session-level state is ever set: scope.ts uses transaction-local `set_config` only.
 * Reads `DATABASE_URL` only; migrations and the seed use `DATABASE_URL_MIGRATE`.
 */
export function createPool(env: { DATABASE_URL?: string }): pg.Pool {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  return new pg.Pool({ connectionString });
}

export const RUNTIME_ROLE_MESSAGE =
  "DATABASE_URL must use the inkwise_app role (no owner, no BYPASSRLS)";

/** Anything that runs one SQL statement: a pg.Pool, a pg.Client or PGlite. */
export interface Queryable {
  query(text: string): Promise<{ rows: unknown[] }>;
}

interface RoleFacts {
  rolsuper: boolean;
  rolbypassrls: boolean;
  owns_tables: boolean;
}

const DEPLOYED = new Set(["staging", "production"]);

/**
 * Startup guard (Requirement 6.3). Refuses, in staging and production, a connection whose
 * role is a superuser, has BYPASSRLS or owns a table in `public`, because RLS would not
 * protect it. In other environments it warns and continues.
 */
export async function assertRuntimeRole(
  pool: Queryable,
  env: { INKWISE_ENV?: string },
  warn: (message: string) => void = console.warn,
): Promise<void> {
  const { rows } = await pool.query(
    `select r.rolsuper, r.rolbypassrls,
            exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname = 'public' and c.relowner = r.oid) as owns_tables
       from pg_roles r where r.rolname = current_user`,
  );
  const role = rows[0] as RoleFacts | undefined;
  const unsafe = !role || role.rolsuper || role.rolbypassrls || role.owns_tables;
  if (!unsafe) return;
  if (DEPLOYED.has(env.INKWISE_ENV ?? "")) throw new Error(RUNTIME_ROLE_MESSAGE);
  warn(`${RUNTIME_ROLE_MESSAGE}. Continuing because INKWISE_ENV is not staging or production.`);
}
