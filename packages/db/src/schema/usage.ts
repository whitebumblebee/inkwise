import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  pgEnum,
  pgPolicy,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id } from "./columns.ts";
import { user } from "./identity.ts";
import { me, systemRows } from "./rls.ts";

export const usageStatus = pgEnum("usage_status", [
  "ok",
  "invalid_output",
  "blocked",
  "provider_error",
  "timeout",
  "budget_exceeded",
  "cancelled",
]);
export const envName = pgEnum("env_name", [
  "local",
  "eval",
  "staging",
  "production",
]);

/** One row per AI call. Holds no text. user_id is nullable for system calls and evals. */
export const usageEvent = pgTable(
  "usage_event",
  {
    id: id(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    env: envName("env").notNull(),
    route: text("route").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    tokensIn: integer("tokens_in").notNull(),
    tokensCached: integer("tokens_cached").notNull(),
    tokensOut: integer("tokens_out").notNull(),
    tokensThinking: integer("tokens_thinking").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    latencyMs: integer("latency_ms").notNull(),
    /** Time spent waiting on the provider; gateway overhead is latency_ms - provider_ms. */
    providerMs: integer("provider_ms"),
    attempts: integer("attempts").notNull(),
    status: usageStatus("status").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("usage_event_user_created_idx").on(t.userId, t.createdAt),
    // A user sees only their own rows, never null-user rows (Requirement 6.9).
    pgPolicy("usage_event_own_select", {
      as: "permissive",
      for: "select",
      to: "public",
      using: sql`${t.userId} is not null and ${t.userId} = ${me}`,
    }),
    // Account deletion unlinks a user's rows; the only update allowed is user_id -> null.
    pgPolicy("usage_event_own_unlink", {
      as: "permissive",
      for: "update",
      to: "public",
      using: sql`${t.userId} is not null and ${t.userId} = ${me}`,
      withCheck: sql`${t.userId} is null`,
    }),
    systemRows("usage_event", "usage", "insert"),
    systemRows("usage_event", "usage", "select"),
  ],
);
