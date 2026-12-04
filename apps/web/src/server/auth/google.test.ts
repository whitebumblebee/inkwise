import { describe, expect, it } from "vitest";
import { GOOGLE_EMAIL_UNVERIFIED, googleVerifiedEmailOnly } from "./google.ts";

// Requirement 1.5 (design §3 "Same-email linking with Google"): linking by email is on for
// Google, so only a Google-verified address may get past the signIn callback.
const google = { provider: "google", type: "oidc" as const, providerAccountId: "sub-1" };

describe("googleVerifiedEmailOnly", () => {
  it("allows a Google profile whose email is verified", () => {
    expect(
      googleVerifiedEmailOnly({
        account: google,
        profile: { email: "writer@example.com", email_verified: true },
      }),
    ).toBe(true);
  });

  it("redirects to /sign-in with GoogleEmailUnverified when Google says unverified", () => {
    expect(
      googleVerifiedEmailOnly({
        account: google,
        profile: { email: "writer@example.com", email_verified: false },
      }),
    ).toBe("/sign-in?error=GoogleEmailUnverified");
    expect(GOOGLE_EMAIL_UNVERIFIED).toBe("/sign-in?error=GoogleEmailUnverified");
  });

  it.each([
    ["email_verified missing", { email: "writer@example.com" }],
    ["email_verified is the string 'true'", { email: "writer@example.com", email_verified: "true" }],
    ["email missing", { email_verified: true }],
    ["email null", { email: null, email_verified: true }],
    ["no profile at all", undefined],
  ])("refuses a Google sign-in with %s", (_label, profile) => {
    expect(googleVerifiedEmailOnly({ account: google, profile })).toBe(GOOGLE_EMAIL_UNVERIFIED);
  });

  it("lets other providers through, since an email link proves ownership itself", () => {
    expect(
      googleVerifiedEmailOnly({
        account: { provider: "resend", type: "email", providerAccountId: "writer@example.com" },
        profile: undefined,
      }),
    ).toBe(true);
  });
});
