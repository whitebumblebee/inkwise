import {
  index,
  integer,
  pgEnum,
  pgTable,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, id, updatedAt } from "./columns.ts";
import { user, workspace } from "./identity.ts";
import { ownRows } from "./rls.ts";

export const genre = pgEnum("genre", [
  "script",
  "blog",
  "social_post",
  "novel_chapter",
  "short_story",
  "technical",
  "email",
]);
export const socialPlatform = pgEnum("social_platform", [
  "x",
  "linkedin",
  "instagram",
]);
export const revisionKind = pgEnum("revision_kind", [
  "auto",
  "named",
  "restore",
]);
export const revisionOrigin = pgEnum("revision_origin", [
  "writer",
  "show_me",
  "write_for_me",
  "mixed",
]);

const owner = () => ({
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspace.id, { onDelete: "cascade" }),
});

export const book = pgTable(
  "book",
  {
    id: id(),
    ...owner(),
    titleEnc: bytea("title_enc").notNull(),
    genre: genre("genre").notNull().default("novel_chapter"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [ownRows("book", t.userId)],
);

export const document = pgTable(
  "document",
  {
    id: id(),
    ...owner(),
    bookId: uuid("book_id").references(() => book.id, { onDelete: "set null" }),
    position: integer("position"),
    genre: genre("genre").notNull(),
    platform: socialPlatform("platform"),
    titleEnc: bytea("title_enc").notNull(),
    intentEnc: bytea("intent_enc"),
    wordCount: integer("word_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("document_user_updated_idx").on(t.userId, t.updatedAt),
    ownRows("document", t.userId),
  ],
);

export const revision = pgTable(
  "revision",
  {
    id: id(),
    ...owner(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => document.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    kind: revisionKind("kind").notNull(),
    origin: revisionOrigin("origin").notNull().default("writer"),
    nameEnc: bytea("name_enc"),
    /** Encoded Yjs state at snapshot time (Y.encodeStateAsUpdate), encrypted. */
    stateEnc: bytea("state_enc").notNull(),
    wordCount: integer("word_count").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("revision_document_idx").on(t.documentId, t.number),
    ownRows("revision", t.userId),
  ],
);
