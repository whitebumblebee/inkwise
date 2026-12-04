import { BudgetExceededError, Gateway, MemoryBudgetStore } from "@inkwise/ai";
import { PgBudgetStore, PgUsageSink, RUNTIME_ROLE_MESSAGE, type Database } from "@inkwise/db";
import { describe, expect, it, vi } from "vitest";
import {
  createGatewayLoader,
  parseAiEnv,
  refuseBudget,
  selectStores,
  type GatewayFactories,
} from "./ai.ts";

// Stand-ins for the database and the pool: the stores only touch them on reserve/record,
// which these tests never call. No real database and no model are used.
const database = {} as Database;
const pool = { query: async () => ({ rows: [] }), end: async () => {} };

function factories(overrides: Partial<GatewayFactories<typeof pool>> = {}) {
  const calls = { pool: 0, role: 0, provider: 0 };
  const f: GatewayFactories<typeof pool> = {
    createPool: () => {
      calls.pool++;
      return pool;
    },
    connect: () => database,
    assertRuntimeRole: async () => {
      calls.role++;
    },
    createProvider: () => {
      calls.provider++;
      return { id: "gemini" } as never;
    },
    report: { captureMessage: () => undefined },
    ...overrides,
  };
  return { f, calls };
}

describe("parseAiEnv", () => {
  it.each(["local", "staging", "production"] as const)("accepts %s", (env) => {
    expect(parseAiEnv({ INKWISE_ENV: env })).toBe(env);
  });

  it.each([undefined, "", "eval", "test", "prod", "Staging"])("refuses %j", (env) => {
    expect(() => parseAiEnv({ INKWISE_ENV: env })).toThrow(/INKWISE_ENV/);
  });
});

describe("selectStores", () => {
  it.each(["staging", "production"] as const)("uses Postgres for budget and usage in %s", (env) => {
    const { budget, usage } = selectStores(env, database);
    expect(budget).toBeInstanceOf(PgBudgetStore);
    expect(usage).toBeInstanceOf(PgUsageSink);
  });

  it("uses the in-memory budget with the Postgres usage sink locally", () => {
    const { budget, usage } = selectStores("local", database);
    expect(budget).toBeInstanceOf(MemoryBudgetStore);
    expect(usage).toBeInstanceOf(PgUsageSink);
  });

  it("builds refusals the gateway recognises", () => {
    const error = refuseBudget("route", "grammar", "staging");
    expect(error).toBeInstanceOf(BudgetExceededError);
    expect(error).toMatchObject({ scope: "route", route: "grammar", env: "staging" });
  });
});

describe("createGatewayLoader", () => {
  it("does nothing until first use, then builds once per process", async () => {
    const { f, calls } = factories();
    const load = createGatewayLoader({ INKWISE_ENV: "local", GEMINI_API_KEY: "k" }, f);
    expect(calls).toEqual({ pool: 0, role: 0, provider: 0 });

    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBeInstanceOf(Gateway);
    expect(b).toBe(a);
    expect(await load()).toBe(a);
    expect(calls.pool).toBe(1);
    expect(calls.provider).toBe(1);
  });

  it("checks the runtime role in staging and production only", async () => {
    for (const [env, expected] of [["local", 0], ["staging", 1], ["production", 1]] as const) {
      const { f, calls } = factories();
      await createGatewayLoader({ INKWISE_ENV: env, GEMINI_API_KEY: "k" }, f)();
      expect(calls.role, env).toBe(expected);
    }
  });

  it("refuses to start on an unsafe role and closes the pool, then retries on the next call", async () => {
    const end = vi.fn(async () => {});
    let unsafe = true;
    const { f, calls } = factories({
      createPool: () => {
        calls.pool++;
        return { ...pool, end };
      },
      assertRuntimeRole: async () => {
        if (unsafe) throw new Error(RUNTIME_ROLE_MESSAGE);
      },
    });
    const load = createGatewayLoader({ INKWISE_ENV: "production", GEMINI_API_KEY: "k" }, f);

    await expect(load()).rejects.toThrow(RUNTIME_ROLE_MESSAGE);
    expect(end).toHaveBeenCalledTimes(1);
    expect(calls.provider).toBe(0);

    unsafe = false;
    await expect(load()).resolves.toBeInstanceOf(Gateway);
    expect(calls.pool).toBe(2);
  });

  it("refuses an unknown environment before opening a connection", async () => {
    const { f, calls } = factories();
    await expect(createGatewayLoader({ INKWISE_ENV: "eval" }, f)()).rejects.toThrow(/INKWISE_ENV/);
    expect(calls.pool).toBe(0);
  });
});
