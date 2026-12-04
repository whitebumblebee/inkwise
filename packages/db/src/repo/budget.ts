import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { uuidv7 } from "@inkwise/core/ids";
import { aiSpendDay, aiSpendReservation } from "../schema/index.ts";
import { withSystem, type Database, type Tx } from "./scope.ts";

/**
 * The gateway's budget store in Postgres (spec 01 design §9, Requirement 15).
 *
 * `packages/ai` does not import `db` and `db` does not import `ai` (design, package
 * boundaries), so the types below match `BudgetStore` in `packages/ai/src/budget.ts`
 * structurally; the composition root (`apps/web/src/server/ai.ts`) typechecks the match.
 * The refusal error is built by an injected `refuse` factory, so the gateway's
 * `instanceof BudgetExceededError` check sees the real class.
 */
export type BudgetScope = "total" | "user" | "route";
export type BudgetEnv = "local" | "eval" | "staging" | "production";

/** Daily caps in USD, as in `budget.config.ts`. `null`/missing means no cap for that scope. */
export interface BudgetCapsLike {
  total: number;
  perUser: number | null;
  perRoute: Partial<Record<string, number>>;
}

export interface BudgetReserveRequest<R extends string = string> {
  env: BudgetEnv;
  route: R;
  userId: string | null;
  micros: number;
  /** The UTC day, `utcDay(now)` from the gateway (YYYY-MM-DD). */
  day: string;
  caps: BudgetCapsLike;
}

export interface PgReservation {
  id: string;
  release(actualMicros: number): Promise<void>;
}

export interface PgBudgetStoreDeps {
  /** Builds the refusal; the composition root passes `new BudgetExceededError(...)`. */
  refuse: (scope: BudgetScope, route: string, env: BudgetEnv) => Error;
  /** Clock in ms since the epoch; tests pass a fake one. */
  now?: () => number;
}

/** A reservation not settled within this time is released (Requirement 15.5). */
export const STALE_AFTER_MS = 10 * 60 * 1000;

const usdToMicros = (usd: number): number => Math.round(usd * 1_000_000);

interface ScopeRow {
  key: string;
  scope: BudgetScope;
  capMicros: number;
  route: string | null;
  userId: string | null;
}

/** The scopes that have a cap, in the order refusals are checked: total, route, user. */
function cappedScopes(req: BudgetReserveRequest): ScopeRow[] {
  const rows: ScopeRow[] = [
    {
      key: "total",
      scope: "total",
      capMicros: usdToMicros(req.caps.total),
      route: null,
      userId: null,
    },
  ];
  const routeCap = req.caps.perRoute[req.route];
  if (routeCap != null)
    rows.push({
      key: `route:${req.route}`,
      scope: "route",
      capMicros: usdToMicros(routeCap),
      route: req.route,
      userId: null,
    });
  if (req.userId && req.caps.perUser != null)
    rows.push({
      key: `user:${req.userId}`,
      scope: "user",
      capMicros: usdToMicros(req.caps.perUser),
      route: null,
      userId: req.userId,
    });
  return rows;
}

function assertMicros(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`${name} must be a non-negative integer of micros`);
}

/** Locks the counter rows for `keys` in one fixed order (scope_key), so reservers never deadlock. */
function lockCounters(tx: Tx, env: BudgetEnv, day: string, keys: string[]) {
  return tx
    .select({
      scopeKey: aiSpendDay.scopeKey,
      reserved: aiSpendDay.reservedMicros,
      settled: aiSpendDay.settledMicros,
    })
    .from(aiSpendDay)
    .where(
      and(
        eq(aiSpendDay.env, env),
        eq(aiSpendDay.day, day),
        inArray(aiSpendDay.scopeKey, keys),
      ),
    )
    .orderBy(aiSpendDay.scopeKey)
    .for("update");
}

async function applyDeltas(
  tx: Tx,
  env: BudgetEnv,
  day: string,
  deltas: Map<string, { reserved: number; settled: number }>,
  at: Date,
): Promise<void> {
  // Rows are already locked; update them in the same order anyway.
  for (const key of [...deltas.keys()].sort()) {
    const d = deltas.get(key)!;
    if (d.reserved === 0 && d.settled === 0) continue;
    await tx
      .update(aiSpendDay)
      .set({
        reservedMicros: sql`${aiSpendDay.reservedMicros} + ${d.reserved}`,
        settledMicros: sql`${aiSpendDay.settledMicros} + ${d.settled}`,
        updatedAt: at,
      })
      .where(
        and(
          eq(aiSpendDay.env, env),
          eq(aiSpendDay.day, day),
          eq(aiSpendDay.scopeKey, key),
        ),
      );
  }
}

/**
 * Reserves worst-case spend atomically against the environment, route and user caps for
 * one UTC day, shared by every instance through `ai_spend_day`. Each call is one
 * transaction in the `budget` system scope. Pass a Database backed by a pool (or several
 * Databases) to reserve over several connections at once.
 */
export class PgBudgetStore {
  private readonly now: () => number;

  constructor(
    private readonly database: Database,
    private readonly deps: PgBudgetStoreDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  async reserve(req: BudgetReserveRequest): Promise<PgReservation> {
    assertMicros("micros", req.micros);
    const { env, day, route, micros } = req;
    const scopes = cappedScopes(req);
    const at = new Date(this.now());

    const id = await withSystem(this.database, "budget", async (tx) => {
      // 1. Stale reservations for this env and day. SKIP LOCKED: a row locked by another
      // transaction is being released (or stale-released) there, and is not waited on.
      const stale = await tx
        .select({
          id: aiSpendReservation.id,
          scopeKeys: aiSpendReservation.scopeKeys,
          micros: aiSpendReservation.micros,
        })
        .from(aiSpendReservation)
        .where(
          and(
            eq(aiSpendReservation.env, env),
            eq(aiSpendReservation.day, day),
            isNull(aiSpendReservation.releasedAt),
            lt(aiSpendReservation.expiresAt, at),
          ),
        )
        .orderBy(aiSpendReservation.id)
        .for("update", { skipLocked: true });

      // 2. Counter rows for the capped scopes, inserted in key order.
      await tx
        .insert(aiSpendDay)
        .values(
          [...scopes]
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map((s) => ({
              id: uuidv7(),
              env,
              day,
              scopeKey: s.key,
              route: s.route,
              userId: s.userId,
            })),
        )
        .onConflictDoNothing({
          target: [aiSpendDay.env, aiSpendDay.day, aiSpendDay.scopeKey],
        });

      // 3. One lock acquisition, in scope_key order, over the request's and the stale rows' counters.
      const keys = new Set(scopes.map((s) => s.key));
      for (const r of stale) for (const k of r.scopeKeys) keys.add(k);
      const locked = await lockCounters(tx, env, day, [...keys]);
      const current = new Map(locked.map((r) => [r.scopeKey, r]));

      const deltas = new Map<string, { reserved: number; settled: number }>();
      const delta = (k: string) => {
        let d = deltas.get(k);
        if (!d) deltas.set(k, (d = { reserved: 0, settled: 0 }));
        return d;
      };
      for (const r of stale)
        for (const k of r.scopeKeys) delta(k).reserved -= r.micros;

      // 4. Refuse if any capped scope would go over, after the stale release.
      for (const s of scopes) {
        const row = current.get(s.key);
        if (!row)
          throw new Error(`budget counter ${s.key} missing after upsert`);
        const used =
          row.settled + row.reserved + (deltas.get(s.key)?.reserved ?? 0);
        if (used + micros > s.capMicros)
          throw this.deps.refuse(s.scope, route, env);
      }

      // 5. Reserve, release the stale rows, and record the reservation.
      for (const s of scopes) delta(s.key).reserved += micros;
      await applyDeltas(tx, env, day, deltas, at);
      if (stale.length > 0)
        await tx
          .update(aiSpendReservation)
          .set({ releasedAt: at, actualMicros: 0 })
          .where(
            inArray(
              aiSpendReservation.id,
              stale.map((r) => r.id),
            ),
          );
      const reservationId = uuidv7();
      await tx.insert(aiSpendReservation).values({
        id: reservationId,
        env,
        day,
        route,
        userId: req.userId,
        scopeKeys: scopes.map((s) => s.key),
        micros,
        expiresAt: new Date(at.getTime() + STALE_AFTER_MS),
      });
      return reservationId;
    });

    return { id, release: (actual) => this.release(id, actual) };
  }

  /**
   * Replaces the reservation with the real cost (Requirement 15.3). Idempotent: a second
   * release, or a release after the stale sweep took the reservation, does nothing.
   */
  async release(reservationId: string, actualMicros: number): Promise<void> {
    assertMicros("actualMicros", actualMicros);
    const at = new Date(this.now());
    await withSystem(this.database, "budget", async (tx) => {
      const [r] = await tx
        .select({
          env: aiSpendReservation.env,
          day: aiSpendReservation.day,
          scopeKeys: aiSpendReservation.scopeKeys,
          micros: aiSpendReservation.micros,
          releasedAt: aiSpendReservation.releasedAt,
        })
        .from(aiSpendReservation)
        .where(eq(aiSpendReservation.id, reservationId))
        .for("update");
      // Missing: the account was deleted and its rows cascaded away.
      if (!r || r.releasedAt) return;
      await tx
        .update(aiSpendReservation)
        .set({ releasedAt: at, actualMicros })
        .where(eq(aiSpendReservation.id, reservationId));
      await lockCounters(tx, r.env, r.day, r.scopeKeys);
      const deltas = new Map(
        r.scopeKeys.map((k) => [
          k,
          { reserved: -r.micros, settled: actualMicros },
        ]),
      );
      await applyDeltas(tx, r.env, r.day, deltas, at);
    });
  }
}
