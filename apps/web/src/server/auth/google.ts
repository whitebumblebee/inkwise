import "server-only";

/**
 * The `signIn` callback (design §3 "Same-email linking with Google", Requirement 1.5).
 * Google has `allowDangerousEmailAccountLinking: true`, so a Google sign-in whose email
 * matches an existing user is linked to that user. That is safe only when Google has
 * verified the address. Auth.js runs `signIn` before it creates or links anything, so
 * refusing here means an unverified address never reaches the linking step.
 *
 * Returning a string makes Auth.js redirect there (authjs.dev/reference/core, `signIn()`),
 * so the person lands on /sign-in with a specific message instead of `error=AccessDenied`.
 * Google's profile carries `email_verified` as a boolean
 * (authjs.dev/getting-started/providers/google, "Email Verified").
 */
export const GOOGLE_EMAIL_UNVERIFIED = "/sign-in?error=GoogleEmailUnverified";

/** The part of Auth.js's `signIn` callback parameters this check reads. */
export interface SignInParams {
  account?: { provider: string; [key: string]: unknown } | null | undefined;
  profile?:
    | { email?: string | null | undefined; email_verified?: unknown }
    | null
    | undefined;
}

export function googleVerifiedEmailOnly({
  account,
  profile,
}: SignInParams): true | string {
  // Email links prove ownership of the address themselves.
  if (account?.provider !== "google") return true;
  if (
    profile?.email_verified === true &&
    typeof profile.email === "string" &&
    profile.email !== ""
  ) {
    return true;
  }
  return GOOGLE_EMAIL_UNVERIFIED;
}
