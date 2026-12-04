import { drizzle } from "drizzle-orm/node-postgres";
import { createPool } from "./client.ts";
import { usageSummary, type UsageEnv } from "./repo/usage.ts";
import type { Database } from "./repo/scope.ts";

/**
 * `pnpm usage:summary <env> [YYYY-MM-DD]`: Requirement 14.7's daily summary per route and
 * model, read as the runtime role (`DATABASE_URL`, `inkwise_app`) in the `usage` system
 * scope. The day defaults to today in UTC. Prints counts and money only, never text.
 */
const ENVS: readonly UsageEnv[] = ["local", "eval", "staging", "production"];
const [env, day = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
if (!ENVS.includes(env as UsageEnv)) {
  console.error(`usage: pnpm usage:summary <${ENVS.join("|")}> [YYYY-MM-DD]`);
  process.exit(1);
}
// Query builder only (no relational queries), so Drizzle needs no schema here.
const pool = createPool(process.env);
try {
  const rows = await usageSummary(drizzle(pool) as unknown as Database, env as UsageEnv, day);
  if (rows.length === 0) console.log(`no usage events for ${env} on ${day} (UTC)`);
  else
    console.table(
      rows.map((r) => ({
        route: r.route,
        model: r.model,
        calls: r.calls,
        "cost $": (r.costMicros / 1_000_000).toFixed(4),
        "cached %": (r.cachedShare * 100).toFixed(1),
        "overhead p95 ms": r.overheadP95Ms ?? "-",
      })),
    );
} finally {
  await pool.end();
}
