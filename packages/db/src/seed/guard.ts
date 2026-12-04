/**
 * The seed's production guard (Requirement 17.5). It runs before any write and has no
 * override. It does not depend on `ALTER DATABASE ... SET inkwise.env`, which Neon's
 * `neondb_owner` (a `neon_superuser` member, not a real superuser) may not be allowed to
 * run; the database-level marker is the `app_meta` row `env`, written by the owner role.
 * `current_setting('inkwise.env', true)` is read as an extra signal only.
 *
 * Messages never contain the URL, the host, the database name or the password.
 */
export const SEED_REFUSED = "Seeding production is not allowed";

export class SeedRefusedError extends Error {
  constructor(
    /** Which check refused, in words that name no host, database or credential. */
    readonly reason: string,
  ) {
    super(SEED_REFUSED);
    this.name = "SeedRefusedError";
  }
}

/** What the target database says about itself. `null` when absent. */
export interface SeedMarker {
  /** `app_meta.value` where `key = 'env'`; null when the row or the table is missing. */
  env: string | null;
  /** `current_setting('inkwise.env', true)`; null (or empty) when not set. */
  setting: string | null;
}

export interface SeedGuardEnv {
  INKWISE_ENV?: string;
  /** The production Neon endpoint host, set in `.envrc` by the product owner (not a secret). */
  INKWISE_PRODUCTION_DB_HOST?: string;
  CI?: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
/** The Postgres service container's host name when a CI job runs in a container. */
const CI_SERVICE_HOST = "postgres";

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
const isProd = (v: string | null | undefined) => norm(v).includes("prod");

interface Target {
  host: string;
  database: string;
  pglite: boolean;
}

function parseTarget(url: string): Target | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol === "pglite:") return { host: "", database: "", pglite: true };
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") return null;
  // libpq lets `?host=` override the authority (and name a socket directory).
  const host = norm(u.searchParams.get("host") ?? u.hostname).replace(/^\[|\]$/g, "");
  let database: string;
  try {
    database = norm(decodeURIComponent(u.pathname.replace(/^\//, "")));
  } catch {
    return null;
  }
  return { host, database, pglite: false };
}

function isLocal(t: Target, env: SeedGuardEnv): boolean {
  if (t.pglite) return true;
  if (t.host === "" || t.host.startsWith("/")) return true; // Unix socket on this machine
  if (LOCAL_HOSTS.has(t.host)) return true;
  return env.CI === "true" && t.host === CI_SERVICE_HOST;
}

/**
 * Throws `SeedRefusedError` (message `Seeding production is not allowed`) when the target
 * may be production. `readMarker` is only called after the checks that need no database.
 */
export async function assertSeedAllowed({
  env,
  url,
  readMarker,
}: {
  env: SeedGuardEnv;
  url: string;
  readMarker: () => Promise<SeedMarker>;
}): Promise<void> {
  if (norm(env.INKWISE_ENV) === "production")
    throw new SeedRefusedError("INKWISE_ENV is production");

  const target = parseTarget(url);
  if (!target) throw new SeedRefusedError("the database URL could not be parsed");
  const prodHost = norm(env.INKWISE_PRODUCTION_DB_HOST);
  if (prodHost && target.host === prodHost)
    throw new SeedRefusedError("the host is INKWISE_PRODUCTION_DB_HOST");
  if (isProd(target.host)) throw new SeedRefusedError("the host name contains 'prod'");
  if (isProd(target.database))
    throw new SeedRefusedError("the database name contains 'prod'");

  const marker = await readMarker();
  if (isProd(marker.env)) throw new SeedRefusedError("the app_meta env marker is production");
  if (isProd(marker.setting)) throw new SeedRefusedError("inkwise.env is production");
  if (norm(marker.env) === "" && !isLocal(target, env))
    throw new SeedRefusedError("the app_meta env marker is missing on a non-local database");
}

type Query = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Reads the marker without writing: missing table, row or setting all read as null. */
export async function readSeedMarker(query: Query): Promise<SeedMarker> {
  const { rows } = await query(
    `select to_regclass('public.app_meta') is not null as present,
            current_setting('inkwise.env', true) as setting`,
  );
  const present = rows[0]?.present === true;
  const rawSetting = rows[0]?.setting;
  const setting = typeof rawSetting === "string" && rawSetting !== "" ? rawSetting : null;
  if (!present) return { env: null, setting };
  const marker = await query(`select value from app_meta where key = 'env'`);
  const value = marker.rows[0]?.value;
  return { env: typeof value === "string" && value !== "" ? value : null, setting };
}
