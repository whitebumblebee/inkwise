/**
 * Errors from repository writes. Drizzle wraps a failed query in an error whose message
 * and `params` hold every bound value, including ciphertext. A write that binds `_enc`
 * values must rethrow through `writeFailed`, which keeps only the operation and the
 * SQLSTATE: no query, no parameters, no cause.
 */
export class RepoWriteError extends Error {
  override readonly name = "RepoWriteError";
  constructor(
    readonly operation: string,
    /** The Postgres SQLSTATE, when the failure came from the database. */
    readonly code: string | undefined,
    /** A fixed reason from the repository, never a value from the input. */
    reason?: string,
  ) {
    super(`${operation} failed${reason ? `: ${reason}` : ""}${code ? ` (SQLSTATE ${code})` : ""}`);
  }
}

/** The SQLSTATE of a database error, looking through Drizzle's wrapper. */
export function sqlState(e: unknown): string | undefined {
  for (let cur: unknown = e, depth = 0; cur && depth < 3; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

export const UNIQUE_VIOLATION = "23505";

export function writeFailed(operation: string, e: unknown): RepoWriteError {
  return new RepoWriteError(operation, sqlState(e));
}
