import { sql, type SQL } from "drizzle-orm";
import { pgPolicy, type AnyPgColumn } from "drizzle-orm/pg-core";
/**
 * Row-level security helpers (design §1). Policies apply to `public`, so they bind the
 * `inkwise_app` runtime role; `FORCE ROW LEVEL SECURITY` (migration 0002) makes them bind a
 * non-BYPASSRLS owner too.
 *
 * `app.user_id` is set transaction-locally by `db.forUser`. When it is unset, `nullif(.., '')`
 * turns the empty setting into null, so no row matches and every write fails WITH CHECK.
 */
export const me: SQL = sql`nullif(current_setting('app.user_id', true), '')::uuid`;
/** Purposes for system access, set transaction-locally by `withSystem`. A closed union. */
export type SystemPurpose = "auth" | "budget" | "usage";
const systemIs = (purpose: SystemPurpose): SQL =>
  // `purpose` comes from the closed union above, never from input.
  sql`current_setting('app.system', true) = ${sql.raw(`'${purpose}'`)}`;
/** The signed-in user's own rows, for every command. */
export const ownRows = (name: string, userId: AnyPgColumn) =>
  pgPolicy(`${name}_own`, {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${userId} = ${me}`,
    withCheck: sql`${userId} = ${me}`,
  });
/**
 * The signed-in user's own rows for one command only (budget tables: select, and delete
 * for account deletion). A null user_id never matches.
 */
export const ownRowsFor = (
  name: string,
  userId: AnyPgColumn,
  forCmd: "select" | "delete",
) =>
  pgPolicy(`${name}_own_${forCmd}`, {
    as: "permissive",
    for: forCmd,
    to: "public",
    using: sql`${userId} = ${me}`,
  });
/**
 * System access for one purpose. Postgres allows only WITH CHECK on INSERT policies and
 * only USING on SELECT policies, so each clause is set only where it is valid.
 */
export const systemRows = (
  name: string,
  purpose: SystemPurpose,
  forCmd: "all" | "select" | "insert" = "all",
) =>
  pgPolicy(`${name}_system_${purpose}_${forCmd}`, {
    as: "permissive",
    for: forCmd,
    to: "public",
    ...(forCmd === "insert" ? {} : { using: systemIs(purpose) }),
    ...(forCmd === "select" ? {} : { withCheck: systemIs(purpose) }),
  });
