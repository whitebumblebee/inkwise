import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  BudgetExceededError,
  Gateway,
  GeminiProvider,
  MemoryBudgetStore,
  type BudgetStore,
  type ModelProvider,
  type UsageFailureReporter,
  type UsageSink,
} from "@inkwise/ai";
import {
  assertRuntimeRole,
  connect,
  createPool,
  PgBudgetStore,
  PgUsageSink,
  type BudgetEnv,
  type BudgetScope,
  type Database,
  type Queryable,
} from "@inkwise/db";

/**
 * The gateway's composition root (design §9). Budgets and usage go to Postgres in staging
 * and production (Requirements 14.4, 15.1); locally the budget is in memory and usage still
 * goes to Postgres. Evals build their own gateway with in-memory stores (evals/src/cli.ts,
 * Requirement 16.7). Caps come from `BUDGET` in packages/ai/src/budget.config.ts.
 */

/** The environments the web app runs in. `eval` has its own composition root. */
export type AiEnv = "local" | "staging" | "production";
const AI_ENVS: readonly AiEnv[] = ["local", "staging", "production"];
const DEPLOYED: ReadonlySet<AiEnv> = new Set(["staging", "production"]);

type EnvVars = Record<string, string | undefined>;

export function parseAiEnv(env: EnvVars): AiEnv {
  const value = env.INKWISE_ENV;
  if (AI_ENVS.includes(value as AiEnv)) return value as AiEnv;
  throw new Error(
    `INKWISE_ENV must be one of ${AI_ENVS.join(", ")} for the web app (got ${JSON.stringify(value ?? null)})`,
  );
}

/** Builds the refusal as the gateway's own error class, so its `instanceof` check holds. */
export const refuseBudget = (scope: BudgetScope, route: string, env: BudgetEnv): Error =>
  new BudgetExceededError(scope, route as BudgetExceededError["route"], env);

export function selectStores(env: AiEnv, database: Database): { budget: BudgetStore; usage: UsageSink } {
  // `satisfies` fails to compile if the Postgres stores drift from the gateway's interfaces.
  const usage = new PgUsageSink(database) satisfies UsageSink;
  const budget = DEPLOYED.has(env)
    ? (new PgBudgetStore(database, { refuse: refuseBudget }) satisfies BudgetStore)
    : new MemoryBudgetStore();
  return { budget, usage };
}

/** What the loader needs from the outside world; tests inject stand-ins. */
export interface GatewayFactories<P extends Queryable & { end(): Promise<void> }> {
  createPool(env: EnvVars): P;
  connect(pool: P): Database;
  assertRuntimeRole(pool: P, env: { INKWISE_ENV?: string }): Promise<void>;
  createProvider(apiKey: string): ModelProvider;
  report: UsageFailureReporter;
}

type RuntimePool = ReturnType<typeof createPool>;

const defaultFactories: GatewayFactories<RuntimePool> = {
  createPool,
  connect,
  assertRuntimeRole: (pool, env) => assertRuntimeRole(pool, env),
  createProvider: (apiKey) => new GeminiProvider(apiKey),
  report: { captureMessage: Sentry.captureMessage },
};

/**
 * Returns a function that builds the gateway on first call and then returns the same one.
 * Nothing runs at import, so `next build` opens no connection and needs no env vars. A
 * failed start (unsafe role, missing key) closes the pool and is retried on the next call.
 */
export function createGatewayLoader<P extends Queryable & { end(): Promise<void> }>(
  env: EnvVars,
  f: GatewayFactories<P>,
): () => Promise<Gateway> {
  let pending: Promise<Gateway> | undefined;
  const build = async (): Promise<Gateway> => {
    const aiEnv = parseAiEnv(env);
    const pool = f.createPool(env);
    try {
      if (DEPLOYED.has(aiEnv)) await f.assertRuntimeRole(pool, { INKWISE_ENV: aiEnv });
      const { budget, usage } = selectStores(aiEnv, f.connect(pool));
      return new Gateway({
        env: aiEnv,
        providers: { gemini: f.createProvider(env.GEMINI_API_KEY ?? "") },
        budget,
        usage,
        report: f.report,
      });
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw error;
    }
  };
  return () => {
    pending ??= build().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** The process-wide gateway for route handlers and server actions. */
export const getGateway = createGatewayLoader(process.env, defaultFactories);
