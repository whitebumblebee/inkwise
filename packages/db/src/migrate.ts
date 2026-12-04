import { resolve } from "node:path";
import { loadRubric } from "@inkwise/core/rubric";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import {
  DEFAULT_RUBRIC_DIR,
  migrateThenSync,
  ownerDatabase,
} from "./registry-sync.ts";
import type { Database } from "./repo/scope.ts";
/**
 * Applies drizzle/ migrations, then runs Registry_Sync. Runs as the Cloud Run Job
 * `inkwise-migrate-<env>` before services deploy (a failure stops the deploy), and locally
 * with `pnpm db:migrate`. Uses the owner's direct URL (`DATABASE_URL_MIGRATE`) only, never
 * the app-role `DATABASE_URL` (spec 01 design §1). The rubric is read from `RUBRIC_DIR`
 * (default `<repo>/rubric`) and validated before anything touches the database. Logs only
 * counts and timings, never data.
 */
const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error("DATABASE_URL_MIGRATE is not set");
  process.exit(1);
}
const rubric = loadRubric(process.env.RUBRIC_DIR ?? DEFAULT_RUBRIC_DIR);
const pool = new pg.Pool({ connectionString: url, max: 1 });
const started = Date.now();
try {
  const db = ownerDatabase(pool);
  const result = await migrateThenSync(
    db as unknown as Database,
    rubric,
    async () => {
      await migrate(db, {
        migrationsFolder: resolve(import.meta.dirname, "../drizzle"),
      });
      console.log(`migrations applied in ${Date.now() - started} ms`);
    },
  );
  console.log(
    `registry synced: ${result.rulesInserted} of ${rubric.rules.size} rules and ${result.packsInserted} of ${rubric.genres.size} genre packs were new`,
  );
} finally {
  await pool.end();
}
