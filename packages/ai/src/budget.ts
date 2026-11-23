import { BUDGET, usdToMicros, type BudgetCaps, type Env } from "./budget.config.ts";
import type { Route } from "./models.ts";

export class BudgetExceededError extends Error {
  constructor(
    readonly scope: "total" | "user" | "route",
    readonly route: Route,
    readonly env: Env,
  ) {
    super(`Daily AI limit reached (${scope}, ${route}, ${env}). Suggestions are paused until tomorrow.`);
    this.name = "BudgetExceededError";
  }
}

export interface Reservation {
  id: string;
  release(actualMicros: number): Promise<void>;
}

/**
 * Atomically reserves spend against the day's caps. The Postgres implementation (spec 01)
 * does one `UPDATE ai_spend_day ... WHERE spent + reserved + $est <= cap RETURNING`; this
 * interface lets the gateway logic be tested without a database.
 */
export interface BudgetStore {
  reserve(req: { env: Env; route: Route; userId: string | null; micros: number; day: string; caps: BudgetCaps }): Promise<Reservation>;
}

export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** In-process store for local runs, evals and tests. Not shared across instances. */
export class MemoryBudgetStore implements BudgetStore {
  private spent = new Map<string, number>();
  private seq = 0;

  async reserve({ env, route, userId, micros, day, caps }: Parameters<BudgetStore["reserve"]>[0]): Promise<Reservation> {
    const keys: { key: string; cap: number | null | undefined; scope: BudgetExceededError["scope"] }[] = [
      { key: `${day}|${env}|total`, cap: caps.total, scope: "total" },
      { key: `${day}|${env}|route|${route}`, cap: caps.perRoute[route], scope: "route" },
      { key: `${day}|${env}|user|${userId ?? "-"}`, cap: userId ? caps.perUser : null, scope: "user" },
    ];
    for (const { key, cap, scope } of keys) {
      if (cap == null) continue;
      if ((this.spent.get(key) ?? 0) + micros > usdToMicros(cap)) throw new BudgetExceededError(scope, route, env);
    }
    for (const { key } of keys) this.spent.set(key, (this.spent.get(key) ?? 0) + micros);
    let released = false;
    return {
      id: String(++this.seq),
      release: async (actual) => {
        if (released) return;
        released = true;
        for (const { key } of keys) this.spent.set(key, (this.spent.get(key) ?? 0) - micros + actual);
      },
    };
  }

  spentMicros(day: string, env: Env): number {
    return this.spent.get(`${day}|${env}|total`) ?? 0;
  }
}

export function capsFor(env: Env): BudgetCaps {
  return BUDGET[env];
}
