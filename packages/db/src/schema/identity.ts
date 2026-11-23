import { boolean, integer, pgTable, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { bytea, createdAt, id } from "./columns.ts";

/**
 * Session 0 skeleton of the data model core (approved in the Session 0 proposal, §b1).
 * Spec 01 adds the Auth.js tables, suggestion, rule, genre_pack, writer_profile, trait,
 * skill_event / skill_state, ai_spend_day, api_token, job_run and row-level security.
 */
export const user = pgTable(
  "user",
  {
    id: id(),
    // The user row is its own owner; user_id equals id so every table carries user_id.
    userId: uuid("user_id").notNull(),
    email: text("email").notNull(),
    name: text("name"),
    emailVerified: timestamp("email_verified", { withTimezone: true }),
    image: text("image"),
    signupSource: text("signup_source").notNull().default("open"),
    waitlisted: boolean("waitlisted").notNull().default(false),
    seeded: boolean("seeded").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_email_key").on(t.email)],
);

export const workspace = pgTable("workspace", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Personal"),
  createdAt: createdAt(),
});

/** One data key per user, wrapped by Cloud KMS. Deleting this row crypto-shreds the account. */
export const userKey = pgTable("user_key", {
  userId: uuid("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  wrappedDek: bytea("wrapped_dek").notNull(),
  kekVersion: integer("kek_version").notNull(),
  createdAt: createdAt(),
});
