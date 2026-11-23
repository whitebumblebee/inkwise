import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { LocalKeyWrapper } from "@inkwise/core/crypto";
import { seedHeavy } from "./run.ts";

/**
 * `pnpm seed [--profile heavy]`. Refuses to run against production unless
 * SEED_CONFIRM_PRODUCTION=yes (and production seeding of demo/judge accounts arrives in 05/07).
 * Deployed envs will wrap keys with Cloud KMS (spec 01); until then seeding needs LOCAL_KEK_BASE64.
 */
const env = process.env.INKWISE_ENV ?? "local";
const profile = process.argv.includes("--profile") ? process.argv[process.argv.indexOf("--profile") + 1] : "heavy";
if (env === "production" && process.env.SEED_CONFIRM_PRODUCTION !== "yes") {
  console.error("Refusing to seed production without SEED_CONFIRM_PRODUCTION=yes");
  process.exit(1);
}
if (profile !== "heavy") {
  console.error(`Unknown profile "${profile}". Available: heavy (demo and judge arrive in specs 05 and 07).`);
  process.exit(1);
}
const url = process.env.DATABASE_URL;
const kek = process.env.LOCAL_KEK_BASE64;
if (!url || !kek) {
  console.error("DATABASE_URL and LOCAL_KEK_BASE64 must be set (see .env.example)");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 2 });
const counts = await seedHeavy(drizzle(pool), new LocalKeyWrapper(Buffer.from(kek, "base64")));
await pool.end();
console.log(`seeded heavy user: ${JSON.stringify(counts)}`);
