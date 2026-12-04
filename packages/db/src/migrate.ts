import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

/**
 * Applies drizzle/ migrations. Runs as the Cloud Run Job `inkwise-migrate-<env>` before
 * services deploy (a failure stops the deploy), and locally with `pnpm db:migrate`.
 * Uses the owner's direct URL (`DATABASE_URL_MIGRATE`) only, never the app-role
 * `DATABASE_URL` (spec 01 design §1). Logs only counts and migration names, never data.
 */
const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error("DATABASE_URL_MIGRATE is not set");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
const started = Date.now();
await migrate(drizzle(pool), {
  migrationsFolder: resolve(import.meta.dirname, "../drizzle"),
});
await pool.end();
console.log(`migrations applied in ${Date.now() - started} ms`);
