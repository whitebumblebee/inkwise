import { pgTable, text } from "drizzle-orm/pg-core";
import { updatedAt } from "./columns.ts";
/**
 * Database-level facts, such as the environment marker (`key = 'env'`) the seed guard checks
 * (task 5.1). No user data, so no RLS; inkwise_app has SELECT only (migration 0004). Written
 * by the owner role (migrations, setup scripts).
 */
export const appMeta = pgTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: updatedAt(),
});
