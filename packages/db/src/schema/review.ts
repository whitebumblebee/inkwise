import { CATEGORIES } from "@inkwise/core/rubric";
import { sql } from "drizzle-orm";
import { check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { bytea, createdAt, id, updatedAt } from "./columns.ts";
import { user, workspace } from "./identity.ts";
import { helpLevel } from "./learning.ts";
import { ownRows } from "./rls.ts";
import { document, revision } from "./writing.ts";
export const ruleCategory = pgEnum("rule_category", CATEGORIES);
export const suggestionSeverity = pgEnum("suggestion_severity", ["low", "medium", "high"]);
export const suggestionStatus = pgEnum("suggestion_status", [
  "open",
  "accepted",
  "edited",
  "rejected",
  "fixed_self",
  "stale",
]);
/** The reject chips of docs/design/components.md §5. */
export const rejectReason = pgEnum("reject_reason", ["my_style", "wrong", "not_now"]);
/**
 * Every field of the Suggestion contract (Requirement 5.4). Writer_Text (the quote and every
 * field that quotes or rewrites the writer) is only in `_enc` columns.
 */
export const suggestion = pgTable(
  "suggestion",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => document.id, { onDelete: "cascade" }),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => revision.id, { onDelete: "cascade" }),
    /** Base64 Yjs relative positions: client ids and clocks, no text. */
    anchorFrom: text("anchor_from").notNull(),
    anchorTo: text("anchor_to").notNull(),
    quoteEnc: bytea("quote_enc").notNull(),
    occurrence: integer("occurrence").notNull(),
    /** Keyed HMAC of the quote, 64 hex. */
    quoteHash: text("quote_hash").notNull(),
    /** Rubric rule id. No FK: retired rules stay in the registry. */
    ruleId: text("rule_id").notNull(),
    category: ruleCategory("category").notNull(),
    severity: suggestionSeverity("severity").notNull(),
    whatIsWrongEnc: bytea("what_is_wrong_enc").notNull(),
    pointerEnc: bytea("pointer_enc").notNull(),
    rewriteEnc: bytea("rewrite_enc"),
    evidenceEnc: bytea("evidence_enc"),
    helpLevel: helpLevel("help_level").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    status: suggestionStatus("status").notNull().default("open"),
    rejectReason: rejectReason("reject_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("suggestion_user_revision_idx").on(t.userId, t.revisionId),
    index("suggestion_user_document_created_idx").on(t.userId, t.documentId, t.createdAt),
    check("suggestion_occurrence_positive", sql`${t.occurrence} >= 1`),
    ownRows("suggestion", t.userId),
  ],
);
