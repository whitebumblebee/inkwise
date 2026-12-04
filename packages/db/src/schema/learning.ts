import { jsonb, integer, pgEnum, pgTable, text, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { bytea, createdAt, id, updatedAt } from "./columns.ts";
import { user, workspace } from "./identity.ts";
import { ownRows } from "./rls.ts";
import { genre } from "./writing.ts";
/** Help levels of packages/core/src/help/machine.ts: pointer → hint → question → mastered. */
export const helpLevel = pgEnum("help_level", ["1", "2", "3", "mastered"]);
const owner = () => ({
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspace.id, { onDelete: "cascade" }),
});
/**
 * One row per profile version (Requirement 5.6). `profiles.insert` adds version max + 1;
 * inkwise_app has no UPDATE grant (migration 0004), so earlier versions never change.
 */
export const writerProfile = pgTable(
  "writer_profile",
  {
    id: id(),
    ...owner(),
    version: integer("version").notNull(),
    /** JSON of traits with evidence quotes: Writer_Text. */
    traitsEnc: bytea("traits_enc").notNull(),
    summaryEnc: bytea("summary_enc"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("writer_profile_version_key").on(t.userId, t.workspaceId, t.version),
    ownRows("writer_profile", t.userId),
  ],
);
/** One row per user, rule and genre (Requirement 5.7). `state` holds counters and day stamps only. */
export const skillState = pgTable(
  "skill_state",
  {
    id: id(),
    ...owner(),
    ruleId: text("rule_id").notNull(),
    genre: genre("genre").notNull(),
    level: helpLevel("level").notNull().default("1"),
    state: jsonb("state").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("skill_state_rule_genre_key").on(t.userId, t.workspaceId, t.ruleId, t.genre),
    ownRows("skill_state", t.userId),
  ],
);
