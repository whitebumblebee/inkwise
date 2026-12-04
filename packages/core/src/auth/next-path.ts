/**
 * Safe post-sign-in redirect (design §3 "Sign-in screens, `next` and messages",
 * Requirements 1.6–1.8). Pure: used by `/sign-in` and the Auth.js `redirect` callback.
 */

export const DEFAULT_NEXT = "/write";

const BASE_ORIGIN = "https://x.invalid";
const MAX_LENGTH = 2048;

/** Auth routes never make sense as a destination after sign-in. */
const AUTH_ROUTE_PREFIXES = ["/sign-in", "/api/auth"] as const;

// Control characters (the URL parser silently strips tab, CR and LF, so "/\t/host"
// would become "//host"), whitespace, and backslashes (browsers treat "\" as "/").
function hasUnsafeChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}
// Percent-encoded "/" or "\" (also double-encoded as %25..), which a later decode
// could turn into "//host" or "/\host".
const ENCODED_SEPARATOR = /%(?:25)*(?:2f|5c)/i;

// The router matches on the percent-decoded path, so "/%61pi/%61uth" must count as
// "/api/auth". A malformed escape can't match a route, so it is checked as written.
function decodeOnce(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function isAuthRoute(pathname: string): boolean {
  const lower = decodeOnce(pathname).toLowerCase();
  return AUTH_ROUTE_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}/`),
  );
}

/**
 * Returns `value` unchanged when it is a single-slash, same-origin path that isn't an
 * auth route; otherwise `/write`. A repeated query parameter uses its first value.
 */
export function safeNext(
  value: string | readonly string[] | null | undefined,
): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) {
    return DEFAULT_NEXT;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return DEFAULT_NEXT;
  if (hasUnsafeChar(raw) || ENCODED_SEPARATOR.test(raw)) return DEFAULT_NEXT;

  let url: URL;
  try {
    url = new URL(raw, BASE_ORIGIN);
  } catch {
    // An unparsable value is not a path on the app.
    return DEFAULT_NEXT;
  }
  if (url.origin !== BASE_ORIGIN || url.pathname.startsWith("//"))
    return DEFAULT_NEXT;
  if (isAuthRoute(url.pathname)) return DEFAULT_NEXT;
  return raw;
}
