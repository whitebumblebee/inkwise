import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { document } from "../schema/index.ts";
import { decodeCursor, encodeCursor, isUuid } from "./cursor.ts";
import type { ScopeContext } from "./scope.ts";

export const PAGE_MAX = 50;

type Genre = (typeof document.genre.enumValues)[number];
type Platform = NonNullable<(typeof document.platform.enumValues)[number]>;

export interface DocumentSummary {
  id: string;
  title: string;
  genre: Genre;
  platform: Platform | null;
  bookId: string | null;
  position: number | null;
  wordCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentDetail extends DocumentSummary {
  deletedAt: Date | null;
}

export interface Page<T> {
  items: T[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

export interface DocumentsRepo {
  /** The user's live documents, newest first: at most 50, ordered (updated_at desc, id desc). */
  list(opts?: { cursor?: string | null | undefined; limit?: number | undefined }): Promise<Page<DocumentSummary>>;
  /** One of the user's documents, or null when it doesn't exist or belongs to someone else. */
  get(id: string): Promise<DocumentDetail | null>;
}

/** Timestamp as UTC text with microseconds, so cursors keep Postgres precision. */
const utcMicros = (col: AnyPgColumn) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const columns = {
  id: document.id,
  titleEnc: document.titleEnc,
  genre: document.genre,
  platform: document.platform,
  bookId: document.bookId,
  position: document.position,
  wordCount: document.wordCount,
  createdAt: document.createdAt,
  updatedAt: document.updatedAt,
};

export function documentsRepo({ tx, userId, codec }: ScopeContext): DocumentsRepo {
  const own = eq(document.userId, userId);

  return {
    async list({ cursor, limit } = {}) {
      const size = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit!), 1), PAGE_MAX) : PAGE_MAX;
      const after = decodeCursor(cursor);
      const conditions: SQL[] = [own, isNull(document.deletedAt)];
      if (after)
        conditions.push(
          sql`(${document.updatedAt}, ${document.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`,
        );
      const rows = await tx
        .select({ ...columns, at: utcMicros(document.updatedAt) })
        .from(document)
        .where(and(...conditions))
        .orderBy(desc(document.updatedAt), desc(document.id))
        .limit(size + 1);
      const pageRows = rows.slice(0, size);
      const last = pageRows.at(-1);
      const nextCursor = rows.length > size && last ? encodeCursor({ at: last.at, id: last.id }) : null;
      if (pageRows.length === 0) return { items: [], nextCursor };
      const c = await codec();
      const items = pageRows.map(({ titleEnc, at: _at, ...rest }) => ({
        ...rest,
        title: c.open("document", "title_enc", rest.id, titleEnc),
      }));
      return { items, nextCursor };
    },

    async get(id) {
      if (!isUuid(id)) return null;
      const [row] = await tx
        .select({ ...columns, deletedAt: document.deletedAt })
        .from(document)
        .where(and(own, eq(document.id, id)));
      if (!row) return null;
      const { titleEnc, ...rest } = row;
      const c = await codec();
      return { ...rest, title: c.open("document", "title_enc", row.id, titleEnc) };
    },
  };
}
