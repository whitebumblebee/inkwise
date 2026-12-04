import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import fc from "fast-check";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../schema/index.ts";
import { insertUser } from "../testing/fixtures.ts";
import { testPg, type TestPg } from "../testing/pg.ts";
import {
  PgBudgetStore,
  STALE_AFTER_MS,
  type BudgetCapsLike,
  type BudgetEnv,
  type BudgetScope,
} from "./budget.ts";
import type { Database } from "./scope.ts";

// Feature: 01-foundation, Property 21: The budget store never exceeds a cap under concurrency
// **Validates: Requirements 15.2, 15.4, 15.5, 15.6**
//
// Part 1 (always): arbitrary interleavings of reserve, release (including double and late
// releases) and clock advances across envs, routes, users and a UTC midnight, on one
// connection (PGlite, or a throwaway database on DATABASE_URL_TEST). A reference model
// predicts every refusal, so the store neither overspends nor refuses spuriously. 100 runs.
//
// Part 2 (only with DATABASE_URL_TEST): true concurrency over a pool of 8 connections,
// several stores (one per "instance") racing small caps, stale sweeps and releases, with a
// monitor connection checking the caps while the race runs. 100 runs (about 5 s on local
// Docker Postgres 17), plus a deterministic race: 16 reserves against a cap that fits 5.
//
// The design has no retry on deadlock or serialization failure (locks are taken in one
// fixed order), so any error other than the refusal fails the property.
//
// The code under test runs as inkwise_app; the checks read as the owner (no RLS).

const PROPERTY =
  "Feature: 01-foundation, Property 21: The budget store never exceeds a cap under concurrency";

class Refused extends Error {
  constructor(
    readonly scope: BudgetScope,
    readonly route: string,
    readonly env: BudgetEnv,
  ) {
    super(`refused ${scope} ${route} ${env}`);
  }
}
const refuse = (s: BudgetScope, r: string, e: BudgetEnv) => new Refused(s, r, e);

const CAPS: BudgetCapsLike = {
  total: 1,
  perUser: 0.4,
  perRoute: { grammar: 0.5, style: 0.5 }, // "ideas" has no route cap
};
const ROUTES = ["grammar", "style", "ideas"] as const;
const ENVS = ["staging", "production"] as const satisfies readonly BudgetEnv[];
const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function capOf(scopeKey: string): number {
  if (scopeKey === "total") return 1_000_000;
  if (scopeKey === "route:grammar" || scopeKey === "route:style") return 500_000;
  if (scopeKey.startsWith("user:")) return 400_000;
  throw new Error(`counter row for an uncapped scope: ${scopeKey}`);
}

/** The capped scopes of a request, in the store's refusal order: total, route, user. */
function scopesOf(route: string, userId: string | null): { key: string; scope: BudgetScope }[] {
  const out: { key: string; scope: BudgetScope }[] = [{ key: "total", scope: "total" }];
  if (CAPS.perRoute[route] != null) out.push({ key: `route:${route}`, scope: "route" });
  if (userId && CAPS.perUser != null) out.push({ key: `user:${userId}`, scope: "user" });
  return out;
}

interface CounterRow {
  env: string;
  day: string;
  scope_key: string;
  reserved: number;
  settled: number;
}
interface ReservationRow {
  id: string;
  env: string;
  day: string;
  scope_keys: string[];
  micros: number;
  actual: number | null;
  released: boolean;
}
interface Snapshot {
  counters: CounterRow[];
  reservations: ReservationRow[];
}

interface Sql {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

async function readSnapshot(sql: Sql, days: string[]): Promise<Snapshot> {
  const counters = await sql.query<{
    env: string;
    day: string;
    scope_key: string;
    reserved: string;
    settled: string;
  }>(
    `select env::text, day::text, scope_key, reserved_micros::text as reserved, settled_micros::text as settled
     from ai_spend_day where day::text = any($1::text[]) order by env, day, scope_key`,
    [days],
  );
  const reservations = await sql.query<{
    id: string;
    env: string;
    day: string;
    scope_keys: string[];
    micros: string;
    actual: string | null;
    released: boolean;
  }>(
    `select id::text, env::text, day::text, scope_keys, micros::text, actual_micros::text as actual,
            released_at is not null as released
     from ai_spend_reservation where day::text = any($1::text[]) order by id`,
    [days],
  );
  return {
    counters: counters.rows.map((r) => ({
      env: r.env,
      day: r.day,
      scope_key: r.scope_key,
      reserved: Number(r.reserved),
      settled: Number(r.settled),
    })),
    reservations: reservations.rows.map((r) => ({
      ...r,
      micros: Number(r.micros),
      actual: r.actual == null ? null : Number(r.actual),
    })),
  };
}

/** settled + reserved <= cap for every counter row. Returns the violations. */
function capViolations(counters: CounterRow[]): string[] {
  return counters
    .filter((c) => c.settled + c.reserved > capOf(c.scope_key))
    .map((c) => `${c.env} ${c.day} ${c.scope_key}: ${c.settled} + ${c.reserved} > ${capOf(c.scope_key)}`);
}

/** Counters derived from the reservation rows: open ones reserve, released ones settle. */
function countersFromReservations(rs: ReservationRow[]): Map<string, { reserved: number; settled: number }> {
  const m = new Map<string, { reserved: number; settled: number }>();
  for (const r of rs)
    for (const k of r.scope_keys) {
      const key = `${r.env}|${r.day}|${k}`;
      const c = m.get(key) ?? { reserved: 0, settled: 0 };
      if (r.released) c.settled += r.actual ?? 0;
      else c.reserved += r.micros;
      m.set(key, c);
    }
  return m;
}

/** The counter rows must equal the sums over the reservation rows, key for key. */
function expectCountersMatchReservations(s: Snapshot): void {
  const derived = countersFromReservations(s.reservations);
  const actual = new Map(s.counters.map((c) => [`${c.env}|${c.day}|${c.scope_key}`, { reserved: c.reserved, settled: c.settled }]));
  const keys = [...new Set([...derived.keys(), ...actual.keys()])].sort();
  const zero = { reserved: 0, settled: 0 };
  expect(Object.fromEntries(keys.map((k) => [k, actual.get(k) ?? zero]))).toEqual(
    Object.fromEntries(keys.map((k) => [k, derived.get(k) ?? zero])),
  );
}

// ---------------------------------------------------------------------------------------
// Part 1: sequential interleavings against a reference model
// ---------------------------------------------------------------------------------------

type Cmd =
  | { t: "reserve"; env: BudgetEnv; route: string; user: 0 | 1 | null; micros: number }
  | { t: "release"; pick: number; pct: number }
  | { t: "advance"; ms: number };

const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant("reserve" as const),
      env: fc.constantFrom(...ENVS),
      route: fc.constantFrom(...ROUTES),
      user: fc.constantFrom(null, 0 as const, 1 as const),
      micros: fc.integer({ min: 0, max: 450_000 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      t: fc.constant("release" as const),
      pick: fc.nat(),
      pct: fc.integer({ min: 0, max: 100 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant("advance" as const),
      ms: fc.integer({ min: 0, max: STALE_AFTER_MS + 5 * 60 * 1000 }),
    }),
  },
);

interface ModelReservation {
  id: string;
  env: string;
  day: string;
  keys: string[];
  micros: number;
  expiresAt: number;
  released: boolean;
  actual: number | null;
}

describe("Property 21 on one connection (interleavings)", () => {
  let t: TestPg;
  let users: [string, string];
  let run = 0;

  beforeAll(async () => {
    t = await testPg();
    const wrapper = new LocalKeyWrapper(newDataKey());
    users = [
      (await insertUser(t, wrapper, "p21-a@example.com")).userId,
      (await insertUser(t, wrapper, "p21-b@example.com")).userId,
    ];
    await t.exec("set role inkwise_app");
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  async function asOwner(days: string[]): Promise<Snapshot> {
    await t.exec("reset role");
    try {
      return await readSnapshot(t, days);
    } finally {
      await t.exec("set role inkwise_app");
    }
  }

  it(PROPERTY, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cmdArb, { minLength: 1, maxLength: 30 }), async (cmds) => {
        // Each run gets its own days, starting 30 minutes before a UTC midnight.
        let clock = Date.parse("2031-01-01T23:30:00Z") + run++ * 3 * DAY_MS;
        const store = new PgBudgetStore(t.db, { refuse, now: () => clock });
        const model: ModelReservation[] = [];
        const days = new Set<string>();
        const daysList = () => [...days];

        const used = (env: string, day: string, key: string, now: number) =>
          model
            .filter((r) => r.env === env && r.day === day && r.keys.includes(key))
            .reduce((sum, r) => sum + (r.released ? (r.actual ?? 0) : r.expiresAt < now ? 0 : r.micros), 0);

        const reserve = async (env: BudgetEnv, route: string, userId: string | null, micros: number, day: string) => {
          days.add(day);
          const scopes = scopesOf(route, userId);
          const over = scopes.find((s) => used(env, day, s.key, clock) + micros > capOf(s.key));
          const before = await asOwner(daysList());
          const outcome = await store
            .reserve({ env, route, userId, micros, day, caps: CAPS })
            .then((r) => ({ ok: true as const, id: r.id }), (e: unknown) => ({ ok: false as const, e }));
          const after = await asOwner(daysList());
          if (!outcome.ok) {
            // Only the budget refusal is allowed, it names the first scope over its cap, it
            // was predicted by the model, and it changes nothing.
            expect(outcome.e).toBeInstanceOf(Refused);
            expect((outcome.e as Refused).scope).toBe(over?.scope);
            expect(after).toEqual(before);
            return;
          }
          expect(over, `accepted ${micros} over the ${over?.key} cap`).toBeUndefined();
          for (const r of model)
            if (r.env === env && r.day === day && !r.released && r.expiresAt < clock) {
              r.released = true;
              r.actual = 0;
            }
          model.push({ id: outcome.id, env, day, keys: scopes.map((s) => s.key), micros, expiresAt: clock + STALE_AFTER_MS, released: false, actual: null });
          return outcome.id;
        };

        const check = async () => {
          const s = await asOwner(daysList());
          expect(capViolations(s.counters)).toEqual([]);
          expectCountersMatchReservations(s);
          expect(
            s.reservations.map((r) => ({ id: r.id, released: r.released, actual: r.actual, micros: r.micros, keys: r.scope_keys })),
          ).toEqual(
            [...model]
              .sort((a, b) => (a.id < b.id ? -1 : 1))
              .map((r) => ({ id: r.id, released: r.released, actual: r.actual, micros: r.micros, keys: r.keys })),
          );
        };

        for (const c of cmds) {
          if (c.t === "advance") clock += c.ms;
          else if (c.t === "reserve") {
            await reserve(c.env, c.route, c.user == null ? null : users[c.user], c.micros, utcDay(clock));
          } else if (model.length > 0) {
            const r = model[c.pick % model.length]!;
            const actual = Math.floor((r.micros * c.pct) / 100);
            await store.release(r.id, actual);
            if (!r.released) {
              r.released = true;
              r.actual = actual;
            }
          }
          await check();
        }

        // Every successful reserve is eventually released or swept: past the stale window,
        // the next reserve on each env and day sweeps whatever was never released.
        clock += STALE_AFTER_MS + 1;
        const sweepers = new Set<string>();
        for (const day of daysList())
          for (const env of ENVS) {
            const id = await reserve(env, "ideas", null, 0, day);
            expect(id).toBeDefined();
            sweepers.add(id!);
          }
        await check();
        const s = await asOwner(daysList());
        expect(s.reservations.filter((r) => !sweepers.has(r.id) && !r.released)).toEqual([]);
        expect(s.counters.filter((c) => c.reserved !== 0)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});

// ---------------------------------------------------------------------------------------
// Part 2: true concurrency over several connections (real Postgres only)
// ---------------------------------------------------------------------------------------

const hasPostgres = Boolean(process.env.DATABASE_URL_TEST);

type RaceOp =
  | { k: "reserve"; env: BudgetEnv; route: string; user: 0 | 1 | null; micros: number; releasePct: number | null; store: number }
  | { k: "releaseLost"; idx: number; pct: number; store: number };

const raceOpArb: fc.Arbitrary<RaceOp> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant("reserve" as const),
      env: fc.constantFrom(...ENVS),
      route: fc.constantFrom(...ROUTES),
      user: fc.constantFrom(null, 0 as const, 1 as const),
      micros: fc.integer({ min: 0, max: 300_000 }),
      releasePct: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
      store: fc.integer({ min: 0, max: 2 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant("releaseLost" as const),
      idx: fc.nat(),
      pct: fc.integer({ min: 0, max: 100 }),
      store: fc.integer({ min: 0, max: 2 }),
    }),
  },
);

describe.runIf(hasPostgres)("Property 21 under true concurrency (DATABASE_URL_TEST)", () => {
  let t: TestPg;
  let pool: pg.Pool;
  let poolDb: Database;
  let monitor: pg.Client;
  let users: [string, string];
  let run = 0;

  beforeAll(async () => {
    t = await testPg();
    if (t.kind !== "postgres" || !t.url) throw new Error("DATABASE_URL_TEST is set but testPg() did not give Postgres");
    const wrapper = new LocalKeyWrapper(newDataKey());
    users = [
      (await insertUser(t, wrapper, "p21c-a@example.com")).userId,
      (await insertUser(t, wrapper, "p21c-b@example.com")).userId,
    ];
    pool = new pg.Pool({ connectionString: t.url, max: 8 });
    // Every pooled connection runs as inkwise_app (queries on a client run in order).
    pool.on("connect", (c) => {
      void c.query("set role inkwise_app");
    });
    poolDb = drizzle({ client: pool, schema }) as unknown as Database;
    monitor = new pg.Client({ connectionString: t.url });
    await monitor.connect();
  }, 120_000);

  afterAll(async () => {
    await monitor?.end();
    await pool?.end();
    await t?.close();
  });

  it("the pool really runs as inkwise_app on several connections", async () => {
    const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
    try {
      const rows = await Promise.all(
        clients.map(async (c) => (await c.query<{ who: string; pid: number }>("select current_user as who, pg_backend_pid() as pid")).rows[0]!),
      );
      expect(rows.map((r) => r.who)).toEqual(["inkwise_app", "inkwise_app", "inkwise_app"]);
      expect(new Set(rows.map((r) => r.pid)).size).toBe(3);
    } finally {
      for (const c of clients) c.release();
    }
  });

  it("16 parallel reserves racing a 500,000-micro route cap: exactly 5 of 100,000 succeed", async () => {
    const day = "2032-06-01";
    const stores = [0, 1, 2].map(() => new PgBudgetStore(poolDb, { refuse }));
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, (_, i) =>
        stores[i % 3]!.reserve({ env: "staging", route: "grammar", userId: null, micros: 100_000, day, caps: CAPS }),
      ),
    );
    const failures = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason as unknown);
    for (const e of failures) expect(e).toBeInstanceOf(Refused);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    const s = await readSnapshot(monitor, [day]);
    expect(capViolations(s.counters)).toEqual([]);
    expectCountersMatchReservations(s);
    expect(s.counters.find((c) => c.scope_key === "route:grammar")).toMatchObject({ reserved: 500_000, settled: 0 });
  }, 60_000);

  it(`${PROPERTY} (pool of 8, 100 runs)`, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            env: fc.constantFrom(...ENVS),
            route: fc.constantFrom(...ROUTES),
            user: fc.constantFrom(null, 0 as const, 1 as const),
            micros: fc.integer({ min: 0, max: 300_000 }),
          }),
          { maxLength: 4 },
        ),
        fc.boolean(),
        fc.array(raceOpArb, { minLength: 8, maxLength: 24 }),
        async (lostSpecs, lostAreStale, ops) => {
          const day = utcDay(Date.parse("2033-01-01T12:00:00Z") + run++ * DAY_MS);
          const t0 = Date.parse(`${day}T12:00:00Z`);
          let clock = t0;
          const stores = [0, 1, 2].map(() => new PgBudgetStore(poolDb, { refuse, now: () => clock }));
          const userOf = (u: 0 | 1 | null) => (u == null ? null : users[u]);

          // Phase A (sequential): reservations whose holder "crashes" and never releases.
          const lost: { id: string; micros: number }[] = [];
          for (const l of lostSpecs) {
            const r = await stores[0]!
              .reserve({ env: l.env, route: l.route, userId: userOf(l.user), micros: l.micros, day, caps: CAPS })
              .catch((e: unknown) => {
                expect(e).toBeInstanceOf(Refused);
                return null;
              });
            if (r) lost.push({ id: r.id, micros: l.micros });
          }

          // Phase B (concurrent): reserves, releases, late releases racing the stale sweep.
          clock = t0 + (lostAreStale ? STALE_AFTER_MS + 1 : 60_000);
          const unexpected: unknown[] = [];
          const violations: string[] = [];
          const toRelease: string[] = [];
          let done = false;
          const watch = (async () => {
            while (!done) violations.push(...capViolations((await readSnapshot(monitor, [day])).counters));
          })();
          await Promise.all(
            ops.map(async (op) => {
              const store = stores[op.store]!;
              try {
                if (op.k === "releaseLost") {
                  if (lost.length === 0) return;
                  const l = lost[op.idx % lost.length]!;
                  await store.release(l.id, Math.floor((l.micros * op.pct) / 100));
                  return;
                }
                const r = await store.reserve({ env: op.env, route: op.route, userId: userOf(op.user), micros: op.micros, day, caps: CAPS });
                if (op.releasePct == null) toRelease.push(r.id);
                else await r.release(Math.floor((op.micros * op.releasePct) / 100));
              } catch (e) {
                if (!(e instanceof Refused)) unexpected.push(e);
              }
            }),
          );
          done = true;
          await watch;
          // No deadlock (40P01), serialization failure (40001) or any other error.
          expect(unexpected).toEqual([]);
          expect(violations).toEqual([]);

          const mid = await readSnapshot(monitor, [day]);
          expect(capViolations(mid.counters)).toEqual([]);
          expectCountersMatchReservations(mid);

          // The holders of phase B finish; then everything left open is swept as stale.
          await Promise.all(toRelease.map((id, i) => stores[i % 3]!.release(id, 0)));
          clock = t0 + 3 * STALE_AFTER_MS;
          const sweepers = new Set<string>();
          for (const env of ENVS)
            sweepers.add((await stores[0]!.reserve({ env, route: "ideas", userId: null, micros: 0, day, caps: CAPS })).id);
          const end = await readSnapshot(monitor, [day]);
          expect(capViolations(end.counters)).toEqual([]);
          expectCountersMatchReservations(end);
          expect(end.reservations.filter((r) => !sweepers.has(r.id) && !r.released)).toEqual([]);
          expect(end.counters.filter((c) => c.reserved !== 0)).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  }, 600_000);
});
