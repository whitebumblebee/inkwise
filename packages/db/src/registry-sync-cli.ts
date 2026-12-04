import { loadRubric } from "@inkwise/core/rubric";
import pg from "pg";
import {
  DEFAULT_RUBRIC_DIR,
  ownerDatabase,
  syncRegistry,
} from "./registry-sync.ts";
import type { Database } from "./repo/scope.ts";
/**
 * `pnpm registry:sync`: Registry_Sync on its own, as the owner role (`DATABASE_URL_MIGRATE`
 * only, never `DATABASE_URL`). Reads the rubric from `RUBRIC_DIR` (default `<repo>/rubric`).
 * Prints counts only.
 */
const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error("DATABASE_URL_MIGRATE is not set");
  process.exit(1);
}
const rubric = loadRubric(process.env.RUBRIC_DIR ?? DEFAULT_RUBRIC_DIR);
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const db = ownerDatabase(pool) as unknown as Database;
  const result = await syncRegistry(db, rubric);
  console.log(
    `registry synced: ${result.rulesInserted} of ${rubric.rules.size} rules and ${result.packsInserted} of ${rubric.genres.size} genre packs were new`,
  );
} finally {
  await pool.end();
}
