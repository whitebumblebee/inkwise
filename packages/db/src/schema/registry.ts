import { is } from "drizzle-orm";
import {
  boolean,
  getTableConfig,
  integer,
  jsonb,
  PgTable,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import * as auth from "./auth.ts";
import * as budget from "./budget.ts";
import { id } from "./columns.ts";
import * as identity from "./identity.ts";
import * as learning from "./learning.ts";
import * as review from "./review.ts";
import * as usage from "./usage.ts";
import * as writing from "./writing.ts";
import { genre } from "./writing.ts";
/**
 * Global_Registry (Requirement 5.5): the rubric and genre packs as synced by Registry_Sync.
 * No user data, so no RLS; inkwise_app has SELECT only (migration 0004).
 */
const syncedAt = () => timestamp("synced_at", { withTimezone: true }).notNull().defaultNow();
export const rule = pgTable(
  "rule",
  {
    id: id(),
    ruleId: text("rule_id").notNull(),
    rubricVersion: integer("rubric_version").notNull(),
    contentHash: text("content_hash").notNull(),
    body: jsonb("body").notNull(),
    retired: boolean("retired").notNull(),
    syncedAt: syncedAt(),
  },
  (t) => [uniqueIndex("rule_rule_id_content_hash_key").on(t.ruleId, t.contentHash)],
);
export const genrePack = pgTable(
  "genre_pack",
  {
    id: id(),
    genre: genre("genre").notNull(),
    version: integer("version").notNull(),
    contentHash: text("content_hash").notNull(),
    body: jsonb("body").notNull(),
    syncedAt: syncedAt(),
  },
  (t) => [uniqueIndex("genre_pack_genre_content_hash_key").on(t.genre, t.contentHash)],
);
/** Every module that may hold a User_Data_Table. A new schema file with user data joins here. */
const userModules: Record<string, unknown>[] = [identity, writing, usage, auth, review, learning, budget];
/**
 * Every table with a `user_id` column, parents before children (foreign-key order).
 * Account deletion walks it in reverse.
 */
export function userDataTables(): PgTable[] {
  const tables = [...new Set(userModules.flatMap((m) => Object.values(m)))]
    .filter((v): v is PgTable => is(v, PgTable))
    .filter((t) => getTableConfig(t).columns.some((c) => c.name === "user_id"));
  const parentsOf = (t: PgTable) =>
    getTableConfig(t)
      .foreignKeys.map((fk) => fk.reference().foreignTable)
      .filter((p) => p !== t && tables.includes(p));
  const ordered: PgTable[] = [];
  const visit = (t: PgTable, path: Set<PgTable>) => {
    if (ordered.includes(t)) return;
    if (path.has(t)) throw new Error(`foreign-key cycle through ${getTableConfig(t).name}`);
    path.add(t);
    for (const p of parentsOf(t)) visit(p, path);
    path.delete(t);
    ordered.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return ordered;
}
/** Writer_Text columns by table, derived from the `_enc` suffix (design "Writer_Text column inventory"). */
export function encryptedColumns(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of userDataTables()) {
    const c = getTableConfig(t);
    const enc = c.columns.map((col) => col.name).filter((n) => n.endsWith("_enc"));
    if (enc.length) out[c.name] = enc;
  }
  return out;
}
