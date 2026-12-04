import "server-only";
import { safeNext, signInMessage } from "@inkwise/core/auth";
import { MagicLinkRateLimited } from "@inkwise/db";

/**
 * Magic-link rate limit, web side (design §3 adapter `createVerificationToken` and the
 * copy table; Requirement 1.14). The repo throws `MagicLinkRateLimited` at 5 live links.
 * Auth.js wraps every adapter error in its `AdapterError`, whose `cause.err` is the
 * original (`@auth/core` lib/init.js `adapterErrorHandler`, errors.js `AuthError`), and the
 * server-side `signIn()` rethrows it. These helpers recognise the error through that
 * wrapping and turn it into the `/sign-in?error=RateLimited` screen and its message.
 *
 * A direct POST to /api/auth/signin/resend (not through the server action) still hits the
 * backstop; Auth.js then redirects with `error=Configuration`, which shows the default copy.
 */
export const RATE_LIMITED = "RateLimited";

const MAX_DEPTH = 8;

/** True when `error`, or an error it wraps, is the repo's MagicLinkRateLimited. */
export function isMagicLinkRateLimited(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_DEPTH && current != null; depth += 1) {
    if (current instanceof MagicLinkRateLimited) return true;
    if (typeof current !== "object") return false;
    const cause: unknown = (current as { cause?: unknown }).cause;
    // AuthError stores the wrapped error as `cause.err`; plain errors use `cause` itself.
    current =
      cause !== null && typeof cause === "object" && !(cause instanceof Error) && "err" in cause
        ? (cause as { err: unknown }).err
        : cause;
  }
  return false;
}

/** Where the sign-in form sends the person when the limit is hit; `next` is kept, made safe. */
export function rateLimitedSignInPath(next: string | null | undefined): string {
  const params = new URLSearchParams({ error: RATE_LIMITED, next: safeNext(next) });
  return `/sign-in?${params.toString()}`;
}

/** "Too many links requested. Try again in 15 minutes." */
export const RATE_LIMITED_MESSAGE = signInMessage(RATE_LIMITED, null) as string;
