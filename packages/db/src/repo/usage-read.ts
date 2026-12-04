import { and, desc, eq, isNotNull, type SQL } from "drizzle-orm";
import { usageEvent } from "../schema/index.ts";
import type { Page } from "./documents.ts";
import { after, pageSize, toPage, utcMicros, type PageOpts } from "./page.ts";
import type { ScopeContext } from "./scope.ts";

// The user-scoped read of usage_event. Writes go through the system scope in repo/usage.ts.

export interface UsageEventRow {
  id: string;
  env: (typeof usageEvent.env.enumValues)[number];
  route: string;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
  latencyMs: number;
  providerMs: number | null;
  attempts: number;
  status: (typeof usageEvent.status.enumValues)[number];
  createdAt: Date;
}

export interface UsageReadRepo {
  /**
   * The user's own AI calls, newest first: at most 50, ordered (created_at desc, id desc).
   * Never a row whose user_id is null (Requirement 6.9).
   */
  list(opts?: PageOpts): Promise<Page<UsageEventRow>>;
}

const columns = {
  id: usageEvent.id,
  env: usageEvent.env,
  route: usageEvent.route,
  model: usageEvent.model,
  promptVersion: usageEvent.promptVersion,
  tokensIn: usageEvent.tokensIn,
  tokensCached: usageEvent.tokensCached,
  tokensOut: usageEvent.tokensOut,
  tokensThinking: usageEvent.tokensThinking,
  costMicros: usageEvent.costMicros,
  latencyMs: usageEvent.latencyMs,
  providerMs: usageEvent.providerMs,
  attempts: usageEvent.attempts,
  status: usageEvent.status,
  createdAt: usageEvent.createdAt,
};

export function usageReadRepo({ tx, userId }: ScopeContext): UsageReadRepo {
  return {
    async list({ cursor, limit } = {}) {
      const size = pageSize(limit);
      const conditions: SQL[] = [isNotNull(usageEvent.userId), eq(usageEvent.userId, userId)];
      const key = after(cursor, usageEvent.createdAt, usageEvent.id);
      if (key) conditions.push(key);
      const rows = await tx
        .select({ ...columns, at: utcMicros(usageEvent.createdAt) })
        .from(usageEvent)
        .where(and(...conditions))
        .orderBy(desc(usageEvent.createdAt), desc(usageEvent.id))
        .limit(size + 1);
      return toPage(rows, size, (page) => page.map(({ at: _at, ...row }) => row));
    },
  };
}
