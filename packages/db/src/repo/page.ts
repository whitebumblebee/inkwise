import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { decodeCursor, encodeCursor } from "./cursor.ts";
import type { Page } from "./documents.ts";

/**
 * Keyset paging shared by the list methods (Requirement 6.10): at most 50 items, ordered
 * `(<time> desc, id desc)`, with an opaque cursor holding the last row's key.
 */
export const LIST_MAX = 50;

export interface PageOpts {
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

/** The page size asked for, clamped to 1..50. */
export function pageSize(limit: number | undefined): number {
  return Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit!), 1), LIST_MAX) : LIST_MAX;
}

/** Timestamp as UTC text with microseconds, so cursors keep Postgres precision. */
export const utcMicros = (col: AnyPgColumn) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The keyset condition for rows after `cursor`; null for the first page (or a bad cursor). */
export function after(cursor: string | null | undefined, at: AnyPgColumn, id: AnyPgColumn): SQL | null {
  const key = decodeCursor(cursor);
  return key ? sql`(${at}, ${id}) < (${key.at}::timestamptz, ${key.id}::uuid)` : null;
}

/** Cuts the `size + 1` rows fetched into a page and its next cursor. */
export function toPage<R extends { at: string; id: string }, T>(
  rows: R[],
  size: number,
  map: (rows: R[]) => T[],
): Page<T> {
  const pageRows = rows.slice(0, size);
  const last = pageRows.at(-1);
  const nextCursor = rows.length > size && last ? encodeCursor({ at: last.at, id: last.id }) : null;
  return { items: pageRows.length === 0 ? [] : map(pageRows), nextCursor };
}
