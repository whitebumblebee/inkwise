import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import type { Database } from "./scope.ts";
import { PgUsageSink, usageSummary, type UsageEventLike } from "./usage.ts";

// Requirements 14.1, 14.2, 14.4, 14.7. Everything runs as inkwise_app (SET ROLE), so
// row-level security applies: only the `usage` system scope can insert or summarise.

let client: PGlite;
let database: Database;
let a: FixtureUser;
let sink: PgUsageSink;

const event = (over: Partial<UsageEventLike> = {}): UsageEventLike => ({
  env: "staging",
  route: "grammar",
  userId: null,
  model: "gemini-4-neon",
  promptVersion: "grammar@v1+abcd1234",
  tokensIn: 1000,
  tokensCached: 800,
  tokensOut: 100,
  tokensThinking: 50,
  costMicros: 2970,
  latencyMs: 1200,
  providerMs: 1150,
  status: "ok",
  attempts: 1,
  ...over,
});

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  a = await insertUser(client, new LocalKeyWrapper(newDataKey()), "a@example.com");
  await client.exec("set role inkwise_app");
  sink = new PgUsageSink(database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** Runs as the owner (no RLS) to seed or inspect rows. */
async function asOwner<T>(text: string, params: unknown[] = []): Promise<T[]> {
  await client.exec("reset role");
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.exec("set role inkwise_app");
  }
}

/** Seeds one usage_event at a given time, as the owner. */
async function seed(e: UsageEventLike, createdAt: string): Promise<void> {
  await asOwner(
    `insert into usage_event (id, user_id, env, route, model, prompt_version, tokens_in, tokens_cached,
       tokens_out, tokens_thinking, cost_micros, latency_ms, provider_ms, attempts, status, created_at)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      e.userId, e.env, e.route, e.model, e.promptVersion, e.tokensIn, e.tokensCached, e.tokensOut,
      e.tokensThinking, e.costMicros, e.latencyMs, e.providerMs, e.attempts, e.status, createdAt,
    ],
  );
}

describe("PgUsageSink.record", () => {
  it("writes one row as inkwise_app through the usage system scope, with every field", async () => {
    const { rows } = await client.query<{ who: string }>("select current_user as who");
    expect(rows).toEqual([{ who: "inkwise_app" }]);
    await sink.record(event({ env: "local", userId: a.userId, status: "cancelled", attempts: 2 }));
    expect(
      await asOwner(
        `select user_id, env, route, model, prompt_version, tokens_in, tokens_cached, tokens_out,
                tokens_thinking, cost_micros::int as cost_micros, latency_ms, provider_ms, attempts, status
           from usage_event where env = 'local'`,
      ),
    ).toEqual([
      {
        user_id: a.userId,
        env: "local",
        route: "grammar",
        model: "gemini-4-neon",
        prompt_version: "grammar@v1+abcd1234",
        tokens_in: 1000,
        tokens_cached: 800,
        tokens_out: 100,
        tokens_thinking: 50,
        cost_micros: 2970,
        latency_ms: 1200,
        provider_ms: 1150,
        attempts: 2,
        status: "cancelled",
      },
    ]);
  });

  it("writes a row with a null user (system calls and evals)", async () => {
    await sink.record(event({ env: "eval" }));
    expect(
      await asOwner(`select user_id from usage_event where env = 'eval'`),
    ).toEqual([{ user_id: null }]);
  });

  it("is the only way in: a direct insert as inkwise_app without the system scope fails", async () => {
    await expect(
      client.query(
        `insert into usage_event (id, env, route, model, prompt_version, tokens_in, tokens_cached,
           tokens_out, tokens_thinking, cost_micros, latency_ms, attempts, status)
         values (gen_random_uuid(), 'production', 'grammar', 'm', 'p', 0, 0, 0, 0, 0, 0, 1, 'ok')`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("propagates a failed write so the gateway's retry sees it", async () => {
    await expect(sink.record(event({ tokensIn: 1.5 }))).rejects.toThrow();
  });
});

describe("usageSummary", () => {
  const DAY = "2026-02-10";
  beforeAll(async () => {
    // production, 2026-02-10: grammar/neon ×2, grammar/hydrogen ×1, style/neon ×1 (no input tokens)
    await seed(event({ env: "production", tokensIn: 1000, tokensCached: 800, costMicros: 3000, latencyMs: 1100, providerMs: 1000 }), `${DAY}T00:00:00Z`);
    await seed(event({ env: "production", tokensIn: 3000, tokensCached: 200, costMicros: 7000, latencyMs: 2050, providerMs: 2000, status: "provider_error" }), `${DAY}T23:59:59.999Z`);
    await seed(event({ env: "production", model: "gemini-4-hydrogen", tokensIn: 500, tokensCached: 0, costMicros: 400 }), `${DAY}T12:00:00Z`);
    await seed(event({ env: "production", route: "style", tokensIn: 0, tokensCached: 0, costMicros: 0, status: "budget_exceeded" }), `${DAY}T08:00:00Z`);
    // Outside the day or the environment: never counted.
    await seed(event({ env: "production", costMicros: 999_999 }), "2026-02-09T23:59:59.999Z");
    await seed(event({ env: "production", costMicros: 999_999 }), "2026-02-11T00:00:00Z");
    await seed(event({ env: "staging", costMicros: 999_999 }), `${DAY}T12:00:00Z`);
  });

  it("totals cost and calls per route and model, for one env and UTC day only", async () => {
    const rows = await usageSummary(database, "production", DAY);
    expect(rows.map(({ overheadP95Ms: _, ...r }) => r)).toEqual([
      { route: "grammar", model: "gemini-4-hydrogen", calls: 1, costMicros: 400, cachedShare: 0 },
      { route: "grammar", model: "gemini-4-neon", calls: 2, costMicros: 10_000, cachedShare: 0.25 },
      { route: "style", model: "gemini-4-neon", calls: 1, costMicros: 0, cachedShare: 0 },
    ]);
  });

  it("reports the p95 gateway overhead (latency_ms - provider_ms) per group", async () => {
    const rows = await usageSummary(database, "production", DAY);
    const neon = rows.find((r) => r.route === "grammar" && r.model === "gemini-4-neon")!;
    // overheads 100 and 50: percentile_cont(0.95) = 50 + 0.95 × 50
    expect(neon.overheadP95Ms).toBeCloseTo(97.5, 6);
  });

  it("returns no rows for a day with no events", async () => {
    expect(await usageSummary(database, "production", "2030-01-01")).toEqual([]);
  });

  it("rejects a day that isn't YYYY-MM-DD", async () => {
    await expect(usageSummary(database, "production", "2026-02-30")).rejects.toThrow(RangeError);
    await expect(usageSummary(database, "production", "10 Feb")).rejects.toThrow(RangeError);
  });
});
