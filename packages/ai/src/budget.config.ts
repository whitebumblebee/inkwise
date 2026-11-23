import type { Route } from "./models.ts";

export type Env = "local" | "eval" | "staging" | "production";

/** Daily caps in USD. The gateway refuses a call that could exceed any of them. */
export interface BudgetCaps {
  total: number;
  perUser: number | null;
  perRoute: Partial<Record<Route, number>>;
}

export const BUDGET: Record<Env, BudgetCaps> = {
  local: { total: 2, perUser: null, perRoute: {} },
  eval: { total: 20, perUser: null, perRoute: {} },
  staging: {
    total: 5,
    perUser: 1,
    perRoute: {
      grammar: 1.5,
      style: 1.5,
      review: 0.4,
      reader_replay: 0.4,
      show_me: 0.3,
      ask: 0.3,
      write_for_me: 0.3,
      profile_update: 0.3,
    },
  },
  production: {
    total: 25,
    perUser: 0.5,
    perRoute: { grammar: 8, style: 8, review: 2, reader_replay: 2, show_me: 1.5, ask: 1.5, write_for_me: 1, profile_update: 1 },
  },
};

export const usdToMicros = (usd: number): number => Math.round(usd * 1_000_000);
