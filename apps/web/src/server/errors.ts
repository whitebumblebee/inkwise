import "server-only";
import { KeysUnavailableError } from "@inkwise/core/crypto";
import { createLogger, type Logger } from "@inkwise/core/observability";

/**
 * The JSON error bodies Inkwise APIs return (design §3 "Guarding pages and APIs", the API
 * table, and the failure-modes table; Requirements 2.3, 3.5, 7.9). A body is only ever a
 * fixed code: no error message, cause, stack or key material is echoed to the client.
 */
export const API_ERRORS = {
  session_expired: 401,
  waitlisted: 403,
  keys_unavailable: 503,
  /**
   * Not in the design's tables: the body for an error no mapper knows. The code says what
   * happened (the server failed this request) instead of a vague "something went wrong".
   */
  internal_error: 500,
} as const;
export type ApiErrorCode = keyof typeof API_ERRORS;

/** The copy a page shows when Cloud KMS is down (Requirement 7.9). */
export const KEYS_UNAVAILABLE_MESSAGE =
  "We can't open your writing right now. Your work is safe. Try again in a minute.";

export function apiError(
  code: ApiErrorCode,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error: code },
    {
      status: API_ERRORS[code],
      // An auth or availability answer is about this request only; never cache it.
      headers: { "Cache-Control": "no-store", ...headers },
    },
  );
}

const defaultLog = createLogger();

/**
 * Turns an error thrown while handling an API request into its response. Every error is
 * logged as `<type>:<code>` only (the logger never keeps a message), so nothing is hidden
 * and no draft text reaches the logs.
 */
export function errorResponse(
  error: unknown,
  log: Logger = defaultLog,
  route?: string,
): Response {
  const fields = route === undefined ? {} : { route };
  if (error instanceof KeysUnavailableError) {
    log.error("keys_unavailable", { ...fields, http_status: 503 }, error);
    // "Try again in a minute" (Requirement 7.9).
    return apiError("keys_unavailable", { "Retry-After": "60" });
  }
  log.error("request", { ...fields, http_status: 500 }, error);
  return apiError("internal_error");
}
