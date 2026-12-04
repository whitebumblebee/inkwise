/**
 * Opaque page cursors (Requirement 6.10). A cursor holds the sort key of the last row on a
 * page: its timestamp as UTC text with microseconds (Postgres precision; a JS Date would
 * drop microseconds and skip or repeat rows) and its id. Anything that doesn't decode to a
 * valid key means "first page".
 */
export interface CursorKey {
  /** `YYYY-MM-DDTHH:MM:SS.ffffffZ`, as produced by `utcMicros` in SQL. */
  at: string;
  id: string;
}

const AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID.test(value);

function isValidAt(at: string): boolean {
  const m = AT.exec(at);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    h < 24 &&
    mi < 60 &&
    s < 60
  );
}

export function encodeCursor(key: CursorKey): string {
  return Buffer.from(JSON.stringify([key.at, key.id]), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined | null): CursorKey | null {
  if (!cursor) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [at, id] = value as unknown[];
    if (typeof at !== "string" || typeof id !== "string") return null;
    if (!isValidAt(at) || !isUuid(id)) return null;
    return { at, id };
  } catch {
    // Not base64 JSON: a stale or hand-edited URL. Spec: a bad cursor means the first page.
    return null;
  }
}
