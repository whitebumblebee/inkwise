import { index, pgTable, primaryKey, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, id } from "./columns.ts";
import { user } from "./identity.ts";
import { ownRows, systemRows } from "./rls.ts";
/**
 * Auth.js tables for Google and email sign-in with database sessions (spec 01 design §3,
 * Requirement 5.1). Reached through the custom adapter in repo/auth.ts under the `auth`
 * system purpose.
 */
/** A linked sign-in provider. No OAuth access, refresh or id tokens are stored. */
export const account = pgTable(
  "account",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("account_provider_account_key").on(t.provider, t.providerAccountId),
    ownRows("account", t.userId),
    systemRows("account", "auth"),
  ],
);
/** A database session. Only the sha256 hex of the session token is stored. */
export const session = pgTable(
  "session",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionTokenHash: text("session_token_hash").notNull().unique("session_token_hash_key"),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [ownRows("session", t.userId), systemRows("session", "auth")],
);
/**
 * Magic-link tokens (already hashed by Auth.js). No user_id: the steering exception for
 * Auth.js's own table. RLS is still enabled and forced; only the `auth` purpose reaches it.
 */
export const verificationToken = pgTable(
  "verification_token",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "verification_token_pkey", columns: [t.identifier, t.token] }),
    index("verification_token_identifier_expires_idx").on(t.identifier, t.expires),
    systemRows("verification_token", "auth"),
  ],
);
