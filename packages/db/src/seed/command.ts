import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { selectKeyWrapper, type KeyWrapperEnv } from "@inkwise/core/crypto";
import { assertSeedAllowed, readSeedMarker, SeedRefusedError, type SeedGuardEnv } from "./guard.ts";
import { seedHeavy, seedRules } from "./run.ts";

export type SeedEnv = SeedGuardEnv &
  KeyWrapperEnv & { DATABASE_URL_MIGRATE?: string; RUBRIC_DIR?: string };

export interface SeedConnection {
  db: Parameters<typeof seedHeavy>[0];
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  close(): Promise<void>;
}

export interface SeedIo {
  log(line: string): void;
  error(line: string): void;
}

/** The owner role on the direct host; pg connects on the first query, not here. */
function connectPg(url: string): SeedConnection {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  return {
    db: drizzle(pool),
    query: async (text, params) => ({ rows: (await pool.query(text, params)).rows }),
    close: () => pool.end(),
  };
}

/** An error's message with the URL and its password removed, whatever produced it. */
function scrub(message: string, url: string): string {
  let out = message.split(url).join("<database url>");
  try {
    const password = decodeURIComponent(new URL(url).password);
    if (password) out = out.split(password).join("***");
  } catch {
    // Not a parseable URL: nothing more to remove.
  }
  return out;
}

/**
 * `pnpm seed [--profile heavy]`. Reads `DATABASE_URL_MIGRATE` only, runs the production
 * guard before anything else touches the database, then wraps data keys with
 * `selectKeyWrapper` (Cloud KMS when `KMS_KEY_NAME` is set). Returns the exit code.
 */
export async function runSeed(
  env: SeedEnv,
  argv: string[],
  io: SeedIo,
  connect: (url: string) => SeedConnection = connectPg,
): Promise<number> {
  const flag = argv.indexOf("--profile");
  const profile = flag >= 0 ? argv[flag + 1] : "heavy";
  if (profile !== "heavy") {
    io.error(`Unknown profile "${profile}". Available: heavy (demo and judge arrive in specs 05 and 07).`);
    return 1;
  }
  const url = env.DATABASE_URL_MIGRATE;
  if (!url) {
    io.error("DATABASE_URL_MIGRATE is not set");
    return 1;
  }
  const conn = connect(url);
  try {
    await assertSeedAllowed({ env, url, readMarker: () => readSeedMarker(conn.query) });
    const wrapper = selectKeyWrapper(env);
    const rules = env.RUBRIC_DIR ? seedRules(env.RUBRIC_DIR) : seedRules();
    const counts = await seedHeavy(conn.db, wrapper, undefined, rules);
    io.log(`seeded heavy user: ${JSON.stringify(counts)}`);
    return 0;
  } catch (error) {
    if (error instanceof SeedRefusedError) {
      io.error(`${error.message} (${error.reason})`);
      return 1;
    }
    io.error(`Seed failed: ${scrub(error instanceof Error ? error.message : String(error), url)}`);
    return 1;
  } finally {
    await conn.close();
  }
}
