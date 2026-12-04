import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { safeNext } from "@inkwise/core/auth";
import type { AuthRepo } from "@inkwise/db";
import { apiError, errorResponse } from "../errors.ts";
import { getAuthRepo } from "./adapter.ts";

/**
 * Who is asking (design §3 "Guarding pages and APIs"; Requirements 2.2–2.4, 3.5, 3.7, 3.8).
 *
 * - `anon`: no session cookie.
 * - `expired`: a session cookie whose token has no live session (expired, signed out
 *   elsewhere, or deleted). The repo's `getSessionAndUser` returns null for both a missing
 *   and an expired row, so a cookie that resolves to nothing is "expired".
 * - `waitlisted` / `admitted`: a live session. A waitlisted user is offered a place first
 *   (`admitIfRoom`), so raising SIGNUP_CAP or allowlisting the email admits them on this
 *   very request.
 */
export type Viewer =
  | { state: "anon" }
  | { state: "expired" }
  | { state: "waitlisted"; userId: string; email: string }
  | { state: "admitted"; userId: string; email: string };
export type SignedInViewer = Extract<Viewer, { userId: string }>;
export type AdmittedViewer = Extract<Viewer, { state: "admitted" }>;

/**
 * Auth.js v5 session cookie names: `__Secure-` over HTTPS (and always on staging and
 * production, see config.ts), plain on local http (authjs.dev/reference/core, `cookies`).
 */
export const SESSION_COOKIES = [
  "__Secure-authjs.session-token",
  "authjs.session-token",
] as const;

/** The part of NextRequest.cookies and next/headers `cookies()` the guard reads. */
export interface CookieSource {
  get(name: string): { value: string } | undefined;
}

export function sessionToken(source: CookieSource): string | undefined {
  for (const name of SESSION_COOKIES) {
    const value = source.get(name)?.value;
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

export async function resolveViewer(
  source: CookieSource,
  repo: AuthRepo,
): Promise<Viewer> {
  const token = sessionToken(source);
  if (token === undefined) return { state: "anon" };
  const found = await repo.getSessionAndUser(token);
  if (found === null) return { state: "expired" };
  const { id: userId, email } = found.user;
  if (found.user.waitlisted && !(await repo.admitIfRoom(userId))) {
    return { state: "waitlisted", userId, email };
  }
  return { state: "admitted", userId, email };
}

/** Pages that a waitlisted person may see (their place, and leaving or deleting). */
export interface GuardOptions {
  allowWaitlisted?: boolean;
}

/**
 * Where a page request goes for each viewer, or null to render the page. `path` is the
 * requested path and query; it is kept in `next` only if `safeNext` accepts it.
 */
export function pageRedirect(
  viewer: Viewer,
  path: string,
  options: GuardOptions = {},
): string | null {
  switch (viewer.state) {
    case "anon":
      return `/sign-in?${new URLSearchParams({ next: safeNext(path) }).toString()}`;
    case "expired":
      return `/sign-in?${new URLSearchParams({ reason: "expired", next: safeNext(path) }).toString()}`;
    case "waitlisted":
      return options.allowWaitlisted === true ? null : "/waitlist";
    case "admitted":
      return null;
  }
}

/**
 * Page-level guard (defence in depth behind proxy.ts): returns the viewer, or redirects.
 * `path` is the page's own path and query, which server components can't read themselves.
 */
export async function requireViewer(
  path: string,
  options: GuardOptions & { getRepo?: () => Promise<AuthRepo> } = {},
): Promise<SignedInViewer> {
  const viewer = await resolveViewer(
    await cookies(),
    await (options.getRepo ?? getAuthRepo)(),
  );
  return requireViewerFrom(viewer, path, options);
}

/** The decision half of `requireViewer`; `redirect()` throws, so it never returns then. */
export function requireViewerFrom(
  viewer: Viewer,
  path: string,
  options: GuardOptions = {},
): SignedInViewer {
  const target = pageRedirect(viewer, path, options);
  if (target !== null || viewer.state === "anon" || viewer.state === "expired") {
    redirect(target ?? "/sign-in");
  }
  return viewer;
}

export type ViewerHandler<C, V extends SignedInViewer> = (
  request: Request,
  context: C,
  viewer: V,
) => Promise<Response> | Response;

interface WithViewerOptions {
  getRepo?: () => Promise<AuthRepo>;
  /** For APIs a waitlisted user may call (sign out, delete account). */
  allowWaitlisted?: boolean;
  /** For the logs: the route's fixed path pattern, never the URL. */
  route?: string;
}

/**
 * Wraps an API route handler: 401 `{ "error": "session_expired" }` without a live session
 * (anon or expired, Requirement 2.3), 403 `{ "error": "waitlisted" }` for a waitlisted user
 * (3.5), and any error thrown while resolving the viewer or handling the request goes
 * through `errorResponse` (KeysUnavailableError → 503 `keys_unavailable`, Requirement 7.9).
 *
 * Note for account deletion (later task): its handler uses `allowWaitlisted: true` and
 * calls `deleteAccount(db, viewer.userId)` from @inkwise/db, never `forUser` directly.
 */
export function withViewer<C>(
  handler: ViewerHandler<C, AdmittedViewer>,
  options?: WithViewerOptions & { allowWaitlisted?: false },
): (request: Request, context: C) => Promise<Response>;
export function withViewer<C>(
  handler: ViewerHandler<C, SignedInViewer>,
  options: WithViewerOptions & { allowWaitlisted: true },
): (request: Request, context: C) => Promise<Response>;
export function withViewer<C>(
  handler: ViewerHandler<C, never>,
  options: WithViewerOptions = {},
): (request: Request, context: C) => Promise<Response> {
  return async (request, context) => {
    try {
      const viewer = await resolveViewer(
        parseCookieHeader(request.headers.get("cookie")),
        await (options.getRepo ?? getAuthRepo)(),
      );
      if (viewer.state === "anon" || viewer.state === "expired") {
        return apiError("session_expired");
      }
      if (viewer.state === "waitlisted" && options.allowWaitlisted !== true) {
        return apiError("waitlisted");
      }
      return await handler(request, context, viewer as never);
    } catch (error) {
      return errorResponse(error, undefined, options.route);
    }
  };
}

/** A `Cookie` request header as a CookieSource (works for Request and NextRequest alike). */
export function parseCookieHeader(header: string | null): CookieSource {
  const jar = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!jar.has(name)) jar.set(name, part.slice(eq + 1).trim());
  }
  return {
    get: (name) => {
      const value = jar.get(name);
      return value === undefined ? undefined : { value };
    },
  };
}
