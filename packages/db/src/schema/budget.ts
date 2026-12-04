import { sql } from "drizzle-orm";
import { bigint, check, date, index, pgTable, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./columns.ts";
import { user } from "./identity.ts";
import { ownRowsFor, systemRows } from "./rls.ts";
import { envName } from "./usage.ts";
/**
 * The gateway's budget store (spec 01 design §9, Requirements 5.8, 15). Money is integer
 * micro-dollars. Rows are written only under the `budget` system purpose; a user can read and
 * (on account deletion) delete their own `user:<uuid>` rows.
 */
export const aiSpendDay = pgTable(
  "ai_spend_day",
  {
    id: id(),
    env: envName("env").notNull(),
    day: date("day").notNull(),
    /** `total`, `route:<route>` or `user:<uuid>`. */
    scopeKey: text("scope_key").notNull(),
    route: text("route"),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    reservedMicros: bigint("reserved_micros", { mode: "number" }).notNull().default(0),
    settledMicros: bigint("settled_micros", { mode: "number" }).notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ai_spend_day_scope_key").on(t.env, t.day, t.scopeKey),
    check("ai_spend_day_micros_non_negative", sql`${t.reservedMicros} >= 0 and ${t.settledMicros} >= 0`),
    ownRowsFor("ai_spend_day", t.userId, "select"),
    ownRowsFor("ai_spend_day", t.userId, "delete"),
    systemRows("ai_spend_day", "budget"),
  ],
);
export const aiSpendReservation = pgTable(
  "ai_spend_reservation",
  {
    id: id(),
    env: envName("env").notNull(),
    day: date("day").notNull(),
    route: text("route").notNull(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    scopeKeys: text("scope_keys").array().notNull(),
    micros: bigint("micros", { mode: "number" }).notNull(),
    actualMicros: bigint("actual_micros", { mode: "number" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("ai_spend_reservation_open_idx").on(t.env, t.day, t.releasedAt, t.expiresAt),
    ownRowsFor("ai_spend_reservation", t.userId, "select"),
    ownRowsFor("ai_spend_reservation", t.userId, "delete"),
    systemRows("ai_spend_reservation", "budget"),
  ],
);
