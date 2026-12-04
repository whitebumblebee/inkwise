import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { newDataKey } from "@inkwise/core/crypto";
import { migrationsFolder } from "../testing/pglite.ts";
import { runSeed, type SeedConnection, type SeedEnv } from "./command.ts";
import {
  assertSeedAllowed,
  SEED_REFUSED,
  SeedRefusedError,
  type SeedMarker,
} from "./guard.ts";

// Requirement 17.5: the seed refuses production before any write, with no override.

const PASSWORD = "s3cret-Pa55word";
const urlFor = (host: string, database = "neondb") =>
  `postgresql://neondb_owner:${PASSWORD}@${host}/${database}?sslmode=require`;
const LOCAL_URL = `postgres://postgres:${PASSWORD}@localhost:5432/inkwise`;
const STAGING_URL = urlFor(
  "ep-quiet-lake-a1b2c3d4.ap-southeast-1.aws.neon.tech",
);
const PROD_HOST = "ep-calm-river-z9y8x7w6.ap-southeast-1.aws.neon.tech";
const KEK = newDataKey().toString("base64");

const client = new PGlite();
const db = drizzle({ client });
const connection: SeedConnection = {
  db: db as never,
  query: async (text, params) => ({
    rows: (await client.query<Record<string, unknown>>(text, params)).rows,
  }),
  close: async () => {},
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
}, 60_000);

async function setMarker(value: string | null) {
  await client.query(`delete from app_meta where key = 'env'`);
  if (value !== null)
    await client.query(`insert into app_meta (key, value) values ('env', $1)`, [
      value,
    ]);
}

/** Row counts of every table in public: the proof that a refused seed wrote nothing. */
async function rowCounts(): Promise<Record<string, number>> {
  const { rows } = await client.query<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const out: Record<string, number> = {};
  for (const { table_name } of rows) {
    const r = await client.query<{ n: number }>(
      `select count(*)::int as n from "${table_name}"`,
    );
    out[table_name] = r.rows[0]!.n;
  }
  return out;
}

async function seed(env: SeedEnv) {
  const lines: string[] = [];
  const io = {
    log: (l: string) => lines.push(l),
    error: (l: string) => lines.push(l),
  };
  const code = await runSeed(
    { LOCAL_KEK_BASE64: KEK, ...env },
    ["node", "cli.ts"],
    io,
    () => connection,
  );
  return { code, output: lines.join("\n") };
}

/** Runs the seed, expects the refusal, and checks that nothing was written or leaked. */
async function expectRefused(env: SeedEnv) {
  const before = await rowCounts();
  const { code, output } = await seed(env);
  expect(code).toBe(1);
  expect(output).toContain(SEED_REFUSED);
  expect(output).not.toContain(PASSWORD);
  expect(output).not.toContain(env.DATABASE_URL_MIGRATE!);
  expect(output).not.toMatch(/neon\.tech|localhost|@/);
  expect(await rowCounts()).toEqual(before);
}

describe("seed production guard (Requirement 17.5)", () => {
  it("refuses when the app_meta marker says production", async () => {
    await setMarker("production");
    await expectRefused({ DATABASE_URL_MIGRATE: LOCAL_URL });
  });

  it("refuses when the host is INKWISE_PRODUCTION_DB_HOST", async () => {
    await setMarker("staging");
    await expectRefused({
      DATABASE_URL_MIGRATE: urlFor(PROD_HOST),
      INKWISE_PRODUCTION_DB_HOST: PROD_HOST,
    });
  });

  it("refuses when the host or the database name contains 'prod'", async () => {
    await setMarker("staging");
    await expectRefused({
      DATABASE_URL_MIGRATE: urlFor("ep-prod-1.ap-southeast-1.aws.neon.tech"),
    });
    await expectRefused({
      DATABASE_URL_MIGRATE: `postgres://postgres:${PASSWORD}@localhost:5432/inkwise_prod`,
    });
  });

  it("refuses when the marker is missing on a non-local target", async () => {
    await setMarker(null);
    await expectRefused({ DATABASE_URL_MIGRATE: STAGING_URL });
  });

  it("refuses when INKWISE_ENV=production, whatever the target says", async () => {
    await setMarker("staging");
    await expectRefused({
      DATABASE_URL_MIGRATE: LOCAL_URL,
      INKWISE_ENV: "production",
    });
  });

  it("refuses when inkwise.env is production even if the marker says staging", async () => {
    await expect(
      assertSeedAllowed({
        env: {},
        url: STAGING_URL,
        readMarker: async () => ({ env: "staging", setting: "production" }),
      }),
    ).rejects.toSatisfy(
      (e) =>
        e instanceof SeedRefusedError &&
        e.message === SEED_REFUSED &&
        e.reason === "inkwise.env is production",
    );
  });

  it("checks env and URL before reading the marker", async () => {
    let reads = 0;
    const readMarker = async (): Promise<SeedMarker> => {
      reads += 1;
      return { env: "staging", setting: null };
    };
    await expect(
      assertSeedAllowed({
        env: { INKWISE_ENV: "production" },
        url: LOCAL_URL,
        readMarker,
      }),
    ).rejects.toThrow(SEED_REFUSED);
    await expect(
      assertSeedAllowed({
        env: {},
        url: urlFor("db.prod.example"),
        readMarker,
      }),
    ).rejects.toThrow(SEED_REFUSED);
    expect(reads).toBe(0);
  });

  it("treats PGlite, loopback and the CI service host as local", async () => {
    const readMarker = async () => ({ env: null, setting: null });
    for (const url of [
      "pglite://memory",
      "postgres://u:p@127.0.0.1/inkwise",
      "postgres://u:p@[::1]:5432/inkwise",
    ])
      await expect(
        assertSeedAllowed({ env: {}, url, readMarker }),
      ).resolves.toBeUndefined();
    await expect(
      assertSeedAllowed({
        env: { CI: "true" },
        url: "postgres://u:p@postgres:5432/inkwise",
        readMarker,
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertSeedAllowed({
        env: {},
        url: "postgres://u:p@postgres:5432/inkwise",
        readMarker,
      }),
    ).rejects.toThrow(SEED_REFUSED);
    // libpq's ?host= overrides the authority, so it can't hide a remote host behind localhost.
    await expect(
      assertSeedAllowed({
        env: {},
        url: `postgres://u:p@localhost/inkwise?host=${PROD_HOST}`,
        readMarker,
      }),
    ).rejects.toThrow(SEED_REFUSED);
  });

  it("allows a local target with no marker", async () => {
    await setMarker(null);
    const { code, output } = await seed({ DATABASE_URL_MIGRATE: LOCAL_URL });
    expect(output).toMatch(/^seeded heavy user: /);
    expect(code).toBe(0);
    const [u] = (
      await client.query<{ n: number }>(`select count(*)::int as n from "user"`)
    ).rows;
    expect(u!.n).toBe(1);
  }, 60_000);

  it("allows a non-local target whose marker is staging", async () => {
    await setMarker("staging");
    const { code, output } = await seed({ DATABASE_URL_MIGRATE: STAGING_URL });
    expect(output).toMatch(/^seeded heavy user: /);
    expect(code).toBe(0);
  }, 60_000);

  it("needs DATABASE_URL_MIGRATE and never falls back to DATABASE_URL", async () => {
    const { code, output } = await seed({ DATABASE_URL: LOCAL_URL } as SeedEnv);
    expect(code).toBe(1);
    expect(output).toBe("DATABASE_URL_MIGRATE is not set");
  });

  it("uses Cloud KMS on staging, never the local key", async () => {
    await setMarker("staging");
    const before = await rowCounts();
    const { code, output } = await seed({
      DATABASE_URL_MIGRATE: STAGING_URL,
      INKWISE_ENV: "staging",
    });
    expect(code).toBe(1);
    expect(output).toContain("LocalKeyWrapper is for local development only");
    expect(await rowCounts()).toEqual(before);
  });
});
