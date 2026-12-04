/**
 * Per-route/model totals over the harness's in-memory usage events (Requirement 16.7:
 * evals never write usage to Postgres). Counts and money only, never text.
 */
export interface UsageEventCounts {
  route: string;
  model: string;
  status: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
}

export interface UsageTotals {
  route: string;
  model: string;
  calls: number;
  /** Calls whose status is not `ok`. */
  failedCalls: number;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
  /** tokensCached / tokensIn; 0 when there were no input tokens (same as usageSummary). */
  cachedShare: number;
}

export function summariseUsage(events: readonly UsageEventCounts[]): UsageTotals[] {
  const groups = new Map<string, UsageTotals>();
  for (const e of events) {
    const k = `${e.route}\u0000${e.model}`;
    const g =
      groups.get(k) ??
      { route: e.route, model: e.model, calls: 0, failedCalls: 0, tokensIn: 0, tokensCached: 0, tokensOut: 0, tokensThinking: 0, costMicros: 0, cachedShare: 0 };
    g.calls += 1;
    if (e.status !== "ok") g.failedCalls += 1;
    g.tokensIn += e.tokensIn;
    g.tokensCached += e.tokensCached;
    g.tokensOut += e.tokensOut;
    g.tokensThinking += e.tokensThinking;
    g.costMicros += e.costMicros;
    groups.set(k, g);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, cachedShare: g.tokensIn > 0 ? g.tokensCached / g.tokensIn : 0 }))
    .sort((a, b) => a.route.localeCompare(b.route) || a.model.localeCompare(b.model));
}
