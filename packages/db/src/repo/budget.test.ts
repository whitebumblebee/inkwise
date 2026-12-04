import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import {
  PgBudgetStore,
  STALE_AFTER_MS,
  type BudgetCapsLike,
  type BudgetEnv,
  type BudgetScope,
} from "./budget.ts";
import type { Database } from "./scope.ts";

// Requirements 15.1, 15.2, 15.3, 15.5, 15.6. The store runs as inkwise_app (SET ROLE), so
// row-level security applies; only its own system-scoped transactions can write.

/** Stands in for packages/ai's BudgetExceededError (db does not import ai). */
class Refused extends Error {
  constructor(
    readonly scope: BudgetScope,
    readonly route: string,
    readonly env: BudgetEnv,
  ) {
    super(`refused ${scope} ${route} ${env}`);
  }
}

const CAPS: BudgetCapsLike = {
  total: 1,
  perUser: 0.5,
  perRoute: { grammar: 0.6, style: 0.6 },
};
const T0 = Date.parse("2026-11-20T08:00:00Z");
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let client: PGlite;
let database: Database;
let a: FixtureUser;
let clock = T0;
let store: PgBudgetStore;

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  a = await insertUser(
    client,
    new LocalKeyWrapper(newDataKey()),
    "a@example.com",
  );
  await client.exec("set role inkwise_app");
  store = new PgBudgetStore(database, {
    refuse: (s, r, e) => new Refused(s, r, e),
    now: () => clock,
  });
}, 120_000);

afterAll(async () => {
  await client.close();
});

/** Reads as the owner (no RLS) to inspect what the store wrote. */
async function asOwner<T>(text: string, params: unknown[]): Promise<T[]> {
  await client.exec("reset role");
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.exec("set role inkwise_app");
  }
}

async function counters(
  env: BudgetEnv,
  day: string,
): Promise<Record<string, { reserved: number; settled: number }>> {
  const rows = await asOwner<{
    scope_key: string;
    reserved: string;
    settled: string;
  }>(
    `select scope_key, reserved_micros::text as reserved, settled_micros::text as settled
     from ai_spend_day where env = $1 and day = $2`,
    [env, day],
  );
  return Object.fromEntries(
    rows.map((r) => [
      r.scope_key,
      { reserved: Number(r.reserved), settled: Number(r.settled) },
    ]),
  );
}

const req = (
  day: string,
  over: Partial<Parameters<PgBudgetStore["reserve"]>[0]> = {},
) => ({
  env: "staging" as BudgetEnv,
  route: "grammar",
  userId: null,
  micros: 100_000,
  day,
  caps: CAPS,
  ...over,
});

async function refusal(p: Promise<unknown>): Promise<Refused> {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Refused);
  return error as Refused;
}

describe("PgBudgetStore.reserve", () => {
  it("runs as inkwise_app, which cannot write the counters outside the store", async () => {
    const { rows } = await client.query<{ who: string }>(
      "select current_user as who",
    );
    expect(rows).toEqual([{ who: "inkwise_app" }]);
    await expect(
      client.query(
        `insert into ai_spend_day (id, env, day, scope_key) values (gen_random_uuid(), 'staging', '2026-01-01', 'total')`,
      ),
    ).rejects.toThrow(/row-level security/);
    await store.reserve(req("2026-01-01"));
    expect((await counters("staging", "2026-01-01")).total).toEqual({
      reserved: 100_000,
      settled: 0,
    });
  });

  it("allows spend up to the cap and refuses past it, naming the route scope", async () => {
    const day = "2026-01-02";
    await store.reserve(req(day, { micros: 600_000 })); // exactly the grammar cap
    const e = await refusal(store.reserve(req(day, { micros: 1 })));
    expect({ scope: e.scope, route: e.route, env: e.env }).toEqual({
      scope: "route",
      route: "grammar",
      env: "staging",
    });
    // The refusal changes nothing.
    expect(await counters("staging", day)).toEqual({
      total: { reserved: 600_000, settled: 0 },
      "route:grammar": { reserved: 600_000, settled: 0 },
    });
    expect(
      await asOwner<{ n: number }>(
        `select count(*)::int as n from ai_spend_reservation where day = $1`,
        [day],
      ),
    ).toEqual([{ n: 1 }]);
  });

  it("names the total scope when the environment cap is reached", async () => {
    const day = "2026-01-03";
    await store.reserve(req(day, { micros: 600_000 }));
    await store.reserve(req(day, { route: "style", micros: 400_000 })); // under the style cap
    expect(
      (await refusal(store.reserve(req(day, { route: "style", micros: 1 }))))
        .scope,
    ).toBe("total");
  });

  it("names the user scope when the user's cap is reached, and other users are unaffected", async () => {
    const day = "2026-01-04";
    await store.reserve(
      req(day, { route: "style", userId: a.userId, micros: 500_000 }),
    );
    const e = await refusal(
      store.reserve(req(day, { route: "style", userId: a.userId, micros: 1 })),
    );
    expect(e.scope).toBe("user");
    await store.reserve(req(day, { route: "style", userId: null, micros: 1 }));
    expect((await counters("staging", day))[`user:${a.userId}`]).toEqual({
      reserved: 500_000,
      settled: 0,
    });
  });

  it("keeps caps per environment and per route independent", async () => {
    const day = "2026-01-05";
    await store.reserve(req(day, { micros: 600_000 }));
    await refusal(store.reserve(req(day, { micros: 1 })));
    await store.reserve(req(day, { env: "production", micros: 600_000 }));
    await store.reserve(req(day, { route: "style", micros: 300_000 }));
    expect(await counters("staging", day)).toEqual({
      total: { reserved: 900_000, settled: 0 },
      "route:grammar": { reserved: 600_000, settled: 0 },
      "route:style": { reserved: 300_000, settled: 0 },
    });
    expect((await counters("production", day)).total).toEqual({
      reserved: 600_000,
      settled: 0,
    });
  });

  it("starts a new UTC day at zero", async () => {
    const today = utcDay(T0);
    const tomorrow = utcDay(T0 + 24 * 60 * 60 * 1000);
    await store.reserve(req(today, { env: "eval", micros: 600_000 }));
    await refusal(store.reserve(req(today, { env: "eval", micros: 1 })));
    await store.reserve(req(tomorrow, { env: "eval", micros: 600_000 }));
    expect((await counters("eval", tomorrow))["route:grammar"]).toEqual({
      reserved: 600_000,
      settled: 0,
    });
  });
});

describe("Reservation.release", () => {
  it("settles the actual cost, frees the difference, and a second release does nothing", async () => {
    const day = "2026-01-06";
    const r = await store.reserve(req(day, { micros: 600_000 }));
    await r.release(100_000);
    const after = await counters("staging", day);
    expect(after["route:grammar"]).toEqual({ reserved: 0, settled: 100_000 });
    await r.release(100_000);
    await r.release(0);
    expect(await counters("staging", day)).toEqual(after);
    await store.reserve(req(day, { micros: 500_000 }));
    await refusal(store.reserve(req(day, { micros: 1 })));
    const [row] = await asOwner<{ actual: string; released: boolean }>(
      `select actual_micros::text as actual, released_at is not null as released from ai_spend_reservation where id = $1`,
      [r.id],
    );
    expect(row).toEqual({ actual: "100000", released: true });
  });

  it("rejects a negative or fractional actual cost", async () => {
    const r = await store.reserve(req("2026-01-07"));
    await expect(r.release(-1)).rejects.toThrow(RangeError);
    await expect(r.release(1.5)).rejects.toThrow(RangeError);
  });
});

describe("stale reservations", () => {
  it("are released 10 minutes after reserve, and a late release then does nothing", async () => {
    const day = "2026-01-08";
    clock = T0;
    const lost = await store.reserve(req(day, { micros: 600_000 }));
    clock = T0 + STALE_AFTER_MS; // exactly 10 minutes: not yet stale
    await refusal(store.reserve(req(day, { micros: 1 })));
    clock = T0 + STALE_AFTER_MS + 1;
    await store.reserve(req(day, { micros: 600_000 }));
    expect((await counters("staging", day))["route:grammar"]).toEqual({
      reserved: 600_000,
      settled: 0,
    });
    const [row] = await asOwner<{ actual: string; released: boolean }>(
      `select actual_micros::text as actual, released_at is not null as released from ai_spend_reservation where id = $1`,
      [lost.id],
    );
    expect(row).toEqual({ actual: "0", released: true });
    await lost.release(50_000);
    expect((await counters("staging", day))["route:grammar"]).toEqual({
      reserved: 600_000,
      settled: 0,
    });
    clock = T0;
  });
});
