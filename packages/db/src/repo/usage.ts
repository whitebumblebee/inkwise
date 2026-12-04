import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { uuidv7 } from "@inkwise/core/ids";
import { usageEvent } from "../schema/index.ts";
import { withSystem, type Database } from "./scope.ts";

/**
 * The gateway's usage sink in Postgres, and the daily summary (spec 01 design §9,
 * Requirement 14). Writes and the summary run in the `usage` system scope; the
 * user-scoped read is repo/usage-read.ts.
 *
 * `db` does not import `ai`, so `UsageEventLike` matches `UsageEvent` in
 * `packages/ai/src/gateway.ts` structurally; the composition root
 * (`apps/web/src/server/ai.ts`) typechecks the match. The event holds no text.
 */
export type UsageEnv = (typeof usageEvent.env.enumValues)[number];
export type UsageStatusLike = (typeof usageEvent.status.enumValues)[number];

export interface UsageEventLike {
  env: UsageEnv;
  route: string;
  userId: string | null;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
  latencyMs: number;
  providerMs: number;
  status: UsageStatusLike;
  attempts: number;
}

export class PgUsageSink {
  constructor(private readonly database: Database) {}

  /** Inserts one row. Failures propagate; the gateway's `recordWithRetry` retries them. */
  async record(event: UsageEventLike): Promise<void> {
    await withSystem(this.database, "usage", async (tx) => {
      await tx.insert(usageEvent).values({
        id: uuidv7(),
        userId: event.userId,
        env: event.env,
        route: event.route,
        model: event.model,
        promptVersion: event.promptVersion,
        tokensIn: event.tokensIn,
        tokensCached: event.tokensCached,
        tokensOut: event.tokensOut,
        tokensThinking: event.tokensThinking,
        costMicros: event.costMicros,
        latencyMs: event.latencyMs,
        providerMs: event.providerMs,
        attempts: event.attempts,
        status: event.status,
      });
    });
  }
}

export interface UsageSummaryRow {
  route: string;
  model: string;
  calls: number;
  costMicros: number;
  /** sum(tokens_cached) / sum(tokens_in); 0 when there were no input tokens. */
  cachedShare: number;
  /** p95 of latency_ms - provider_ms (gateway overhead, Requirement 18.4); null if no row has provider_ms. */
  overheadP95Ms: number | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC bounds [start, end) of a YYYY-MM-DD day. */
function utcDayBounds(day: string): { start: Date; end: Date } {
  const start = new Date(`${day}T00:00:00.000Z`);
  if (!DAY.test(day) || Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== day)
    throw new RangeError("day must be a YYYY-MM-DD date");
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

/**
 * Cost, call count, cached-token share and gateway overhead per route and model, for one
 * environment and one UTC day (Requirement 14.7), ordered by route then model.
 */
export async function usageSummary(
  database: Database,
  env: UsageEnv,
  day: string,
): Promise<UsageSummaryRow[]> {
  const { start, end } = utcDayBounds(day);
  const rows = await withSystem(database, "usage", (tx) =>
    tx
      .select({
        route: usageEvent.route,
        model: usageEvent.model,
        calls: sql<string>`count(*)`,
        costMicros: sql<string>`coalesce(sum(${usageEvent.costMicros}), 0)`,
        cachedShare: sql<string>`coalesce(sum(${usageEvent.tokensCached})::float8 / nullif(sum(${usageEvent.tokensIn}), 0), 0)`,
        overheadP95Ms: sql<string | null>`percentile_cont(0.95) within group (order by ${usageEvent.latencyMs} - ${usageEvent.providerMs})`,
      })
      .from(usageEvent)
      .where(and(eq(usageEvent.env, env), gte(usageEvent.createdAt, start), lt(usageEvent.createdAt, end)))
      .groupBy(usageEvent.route, usageEvent.model)
      .orderBy(asc(usageEvent.route), asc(usageEvent.model)),
  );
  // Aggregates come back as strings (bigint, numeric) from node-postgres; convert once here.
  return rows.map((r) => ({
    route: r.route,
    model: r.model,
    calls: Number(r.calls),
    costMicros: Number(r.costMicros),
    cachedShare: Number(r.cachedShare),
    overheadP95Ms: r.overheadP95Ms == null ? null : Number(r.overheadP95Ms),
  }));
}
