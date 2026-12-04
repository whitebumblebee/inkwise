/**
 * Sign-in screen copy (design §3, the copy table; Requirements 1.9–1.12, 1.14, 2.4).
 * Pure: maps the Auth.js `error` and our `reason` query parameters to the message shown.
 */

export const INVALID_EMAIL_MESSAGE = "Enter an email address like name@example.com.";
export const SIGNED_OUT_MESSAGE = "You were signed out. Sign in to carry on where you were.";
export const DEFAULT_SIGN_IN_MESSAGE =
  "Sign-in didn't finish. Try again or use the other option.";

const GOOGLE_DIDNT_FINISH = "Google sign-in didn't finish. Try again or use your email.";

/** Known `error` codes. `RateLimited` and `InvalidEmail` come from our server action. */
export const SIGN_IN_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  Verification: "That link has expired. Enter your email for a new one.",
  EmailSignin: "We couldn't send the email. Try again in a minute.",
  OAuthCallbackError: GOOGLE_DIDNT_FINISH,
  OAuthSignin: GOOGLE_DIDNT_FINISH,
  AccessDenied: GOOGLE_DIDNT_FINISH,
  GoogleEmailUnverified: "Google hasn't verified this email. Use the email link instead.",
  RateLimited: "Too many links requested. Try again in 15 minutes.",
  InvalidEmail: INVALID_EMAIL_MESSAGE,
});

type Param = string | readonly string[] | null | undefined;

function first(param: Param): string | undefined {
  const value = Array.isArray(param) ? param[0] : param;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The message for the sign-in screen, or null when there is nothing to say.
 * An `error` wins over `reason`; an unknown `error` gets the default copy.
 */
export function signInMessage(error: Param, reason: Param): string | null {
  const code = first(error);
  if (code !== undefined) {
    return Object.hasOwn(SIGN_IN_ERROR_MESSAGES, code)
      ? (SIGN_IN_ERROR_MESSAGES[code] as string)
      : DEFAULT_SIGN_IN_MESSAGE;
  }
  return first(reason) === "expired" ? SIGNED_OUT_MESSAGE : null;
}
