import "server-only";
import { DEFAULT_NEXT, safeNext } from "@inkwise/core/auth";

/**
 * The Auth.js `redirect` and `session` callbacks (design §3 config shape; Requirements
 * 1.6–1.8, Property 1). Contracts checked in the installed @auth/core 0.41 and on
 * authjs.dev/reference/core (`callbacks.redirect`, `callbacks.session`).
 */

/**
 * Auth.js calls `redirect({ url, baseUrl })` for the sign-in `callbackUrl` (form field,
 * query or cookie), for a string returned by the `signIn` callback, and for the sign-out
 * `redirectTo`. `baseUrl` is the request origin. The result must be absolute.
 *
 * - Another origin, or anything that doesn't parse: `/write`.
 * - The sign-in screens (`/sign-in`, `/sign-in/check-email`) are allowed with their query:
 *   sign-out lands on `/sign-in` (2.1) and the verified-email check sends
 *   `/sign-in?error=GoogleEmailUnverified` (1.5). They are rebuilt from the parsed URL on
 *   `baseUrl`, so they stay same-origin.
 * - Every other path must pass `safeNext`, the same check `/sign-in` applies to `next`.
 *   A same-origin absolute URL is checked as its path, query and hash.
 */
const SIGN_IN_SCREENS: ReadonlySet<string> = new Set(["/sign-in", "/sign-in/check-email"]);

export function safeRedirect({ url, baseUrl }: { url: string; baseUrl: string }): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    // Auth.js always passes the request origin; refuse to build anything from junk.
    return DEFAULT_NEXT;
  }
  const fallback = `${base.origin}${DEFAULT_NEXT}`;
  let target: URL;
  try {
    target = new URL(url, base.origin);
  } catch {
    return fallback;
  }
  if (target.origin !== base.origin) return fallback;
  if (SIGN_IN_SCREENS.has(target.pathname)) {
    return `${base.origin}${target.pathname}${target.search}`;
  }
  const relative = url.startsWith("/") ? url : `${target.pathname}${target.search}${target.hash}`;
  return `${base.origin}${safeNext(relative)}`;
}

/** What the session endpoint and `auth()` expose: no session token, no internal flags. */
export interface InkwiseSession {
  user: { id: string; name: string | null; email: string; image: string | null };
  expires: string;
}

/**
 * With database sessions Auth.js calls `session({ session, user })`, where `session` is
 * the stored row spread with the user (including `sessionToken`). Building the result
 * field by field keeps the token, which lives in an HttpOnly cookie, out of the JSON that
 * `/api/auth/session` returns to the browser, and adds `user.id`.
 */
export function addUserId({
  session,
  user,
}: {
  session: { expires: Date | string };
  user: { id: string; name?: string | null; email: string; image?: string | null };
}): InkwiseSession {
  const expires = session.expires instanceof Date ? session.expires.toISOString() : session.expires;
  return {
    user: { id: user.id, name: user.name ?? null, email: user.email, image: user.image ?? null },
    expires,
  };
}
