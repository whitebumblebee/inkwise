import { describe, expect, it } from "vitest";
import { INVALID_EMAIL_MESSAGE, signInMessage } from "./messages.ts";

describe("signInMessage", () => {
  it.each([
    ["Verification", "That link has expired. Enter your email for a new one."],
    ["EmailSignin", "We couldn't send the email. Try again in a minute."],
    ["OAuthCallbackError", "Google sign-in didn't finish. Try again or use your email."],
    ["OAuthSignin", "Google sign-in didn't finish. Try again or use your email."],
    ["AccessDenied", "Google sign-in didn't finish. Try again or use your email."],
    ["GoogleEmailUnverified", "Google hasn't verified this email. Use the email link instead."],
    ["RateLimited", "Too many links requested. Try again in 15 minutes."],
    ["InvalidEmail", "Enter an email address like name@example.com."],
  ])("maps error=%s to the design copy", (error, message) => {
    expect(signInMessage(error, undefined)).toBe(message);
  });

  it("maps reason=expired to the signed-out copy", () => {
    expect(signInMessage(undefined, "expired")).toBe(
      "You were signed out. Sign in to carry on where you were.",
    );
  });

  it("exports the invalid-email copy for the form state", () => {
    expect(INVALID_EMAIL_MESSAGE).toBe("Enter an email address like name@example.com.");
  });

  it.each(["Configuration", "Callback", "verification", "Default", "<script>"])(
    "maps any other error (%s) to the default copy",
    (error) => {
      expect(signInMessage(error, undefined)).toBe(
        "Sign-in didn't finish. Try again or use the other option.",
      );
    },
  );

  it("does not treat inherited object keys as known errors", () => {
    expect(signInMessage("toString", undefined)).toBe(
      "Sign-in didn't finish. Try again or use the other option.",
    );
  });

  it("returns null when there is no error and no known reason", () => {
    expect(signInMessage(undefined, undefined)).toBeNull();
    expect(signInMessage("", "")).toBeNull();
    expect(signInMessage(undefined, "other")).toBeNull();
  });

  it("prefers the error over the reason", () => {
    expect(signInMessage("Verification", "expired")).toBe(
      "That link has expired. Enter your email for a new one.",
    );
  });

  it("uses the first value of a repeated parameter", () => {
    expect(signInMessage(["EmailSignin", "Verification"], undefined)).toBe(
      "We couldn't send the email. Try again in a minute.",
    );
    expect(signInMessage(undefined, ["expired"])).toBe(
      "You were signed out. Sign in to carry on where you were.",
    );
  });

  it("never returns the generic 'something went wrong'", () => {
    for (const e of ["x", "Verification", "EmailSignin", "AccessDenied"]) {
      expect(signInMessage(e, undefined)?.toLowerCase()).not.toContain("something went wrong");
    }
  });
});
