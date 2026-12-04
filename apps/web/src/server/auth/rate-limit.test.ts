import { AuthError } from "next-auth";
import { describe, expect, it } from "vitest";
import { MagicLinkRateLimited } from "@inkwise/db";
import { isMagicLinkRateLimited, RATE_LIMITED_MESSAGE, rateLimitedSignInPath } from "./rate-limit.ts";

// Requirement 1.14 and the sign-in copy table: the repo's backstop error becomes the
// RateLimited screen even after Auth.js wraps it (AuthError keeps it as `cause.err`).
// Auth.js's AdapterError is built as `new AdapterError(e)`; the public typings only list the
// string overloads, so the runtime Error overload is reached through a cast.
const wrapLikeAuthJs = (e: Error): AuthError =>
  new (AuthError as unknown as new (cause: Error) => AuthError)(e);
describe("isMagicLinkRateLimited", () => {
  it("recognises the repo error, bare and as Auth.js wraps it", () => {
    const limited = new MagicLinkRateLimited();
    expect(isMagicLinkRateLimited(limited)).toBe(true);
    const wrapped = wrapLikeAuthJs(limited);
    expect(isMagicLinkRateLimited(wrapped)).toBe(true);
    expect(isMagicLinkRateLimited(new Error("send failed", { cause: wrapped }))).toBe(true);
  });

  it.each([
    ["another error", new Error("Too many requests")],
    ["another Auth.js error", wrapLikeAuthJs(new Error("db down"))],
    ["a string", "RateLimited"],
    ["null", null],
  ])("is false for %s", (_label, value) => {
    expect(isMagicLinkRateLimited(value)).toBe(false);
  });
});

describe("rateLimitedSignInPath", () => {
  it("shows the RateLimited message and keeps a safe next", () => {
    expect(rateLimitedSignInPath("/write/abc")).toBe("/sign-in?error=RateLimited&next=%2Fwrite%2Fabc");
    expect(rateLimitedSignInPath("https://evil.example")).toBe("/sign-in?error=RateLimited&next=%2Fwrite");
    expect(rateLimitedSignInPath(undefined)).toBe("/sign-in?error=RateLimited&next=%2Fwrite");
    expect(RATE_LIMITED_MESSAGE).toBe("Too many links requested. Try again in 15 minutes.");
  });
});
