import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import * as schema from "../schema/index.ts";
import type { Database } from "./scope.ts";

/**
 * Drizzle over a runtime pool from `createPool`, for `createDb`, `PgBudgetStore` and
 * `PgUsageSink`. Apps call this instead of importing drizzle-orm (Requirement 6.8). It
 * opens no connection by itself; the pool connects on the first query.
 */
export function connect(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}
