import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addUserId, safeRedirect } from "./callbacks.ts";
import { authConfig, createAuth } from "./config.ts";
import { memoryAuthRepo } from "./testing/memory-auth-repo.ts";

// Design §3 config shape: `redirect: safeRedirect`, `session: addUserId` (Requirements
// 1.6–1.8 and the safe-redirect property).
const baseUrl = "https://app.example.test";
const go = (url: string) => safeRedirect({ url, baseUrl });

describe("safeRedirect", () => {
  it.each([
    ["/write", `${baseUrl}/write`],
    ["/write/abc?tab=history#p3", `${baseUrl}/write/abc?tab=history#p3`],
    [`${baseUrl}/settings/account`, `${baseUrl}/settings/account`],
  ])("keeps the same-origin destination %s", (url, expected) => {
    expect(go(url)).toBe(expected);
  });

  it.each([
    "https://evil.example/write",
    "//evil.example/write",
    "/\\evil.example",
    "javascript:alert(1)",
    "http://app.example.test/write", // same host, other scheme: another origin
    "https://app.example.test.evil.example/write",
    "/%2F%2Fevil.example",
    "/api/auth/signin",
  ])("falls back to /write on this origin for %j", (url) => {
    expect(go(url)).toBe(`${baseUrl}/write`);
  });

  it.each([
    ["/sign-in", `${baseUrl}/sign-in`],
    [
      "/sign-in?error=GoogleEmailUnverified",
      `${baseUrl}/sign-in?error=GoogleEmailUnverified`,
    ],
    [`${baseUrl}/sign-in/check-email`, `${baseUrl}/sign-in/check-email`],
  ])(
    "lets Auth.js land on the sign-in screen %s (sign-out, signIn callback)",
    (url, expected) => {
      expect(go(url)).toBe(expected);
    },
  );
});

describe("addUserId", () => {
  it("adds user.id and keeps only the public fields", () => {
    const expires = new Date("2026-12-31T00:00:00.000Z");
    const result = addUserId({
      session: { sessionToken: "secret-token", userId: "u1", expires } as never,
      user: {
        id: "0190-user",
        email: "writer@example.com",
        name: "Asha",
        image: null,
        waitlisted: false,
      } as never,
    });
    expect(result).toEqual({
      user: {
        id: "0190-user",
        name: "Asha",
        email: "writer@example.com",
        image: null,
      },
      expires: "2026-12-31T00:00:00.000Z",
    });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });
});

describe("the callbacks in the Auth.js config", () => {
  beforeEach(() => {
    vi.stubEnv(
      "AUTH_SECRET",
      "test-only-secret-not-used-anywhere-else-0123456789",
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("wires safeRedirect and addUserId", () => {
    const config = authConfig({
      env: { INKWISE_ENV: "local" },
      getRepo: async () => memoryAuthRepo(),
    });
    expect(config.callbacks?.redirect).toBe(safeRedirect);
    expect(config.callbacks?.session).toBe(addUserId);
  });

  it("/api/auth/session returns the user id and never the session token", async () => {
    const repo = memoryAuthRepo();
    const user = await repo.createUser({ email: "writer@example.com" });
    await repo.createSession({
      sessionToken: "session-token-value",
      userId: user.id,
      expires: new Date(Date.now() + 24 * 3600 * 1000),
    });
    const { handlers } = createAuth({
      env: { INKWISE_ENV: "local" },
      getRepo: async () => repo,
    });
    const res = await handlers.GET(
      new NextRequest("http://localhost:3000/api/auth/session", {
        headers: { cookie: "authjs.session-token=session-token-value" },
      }),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      user: { id: user.id, email: "writer@example.com" },
    });
    expect(text).not.toContain("session-token-value");
    expect(text).not.toContain("waitlisted");
  });

  it("a crafted callbackUrl to another site ends on /write", async () => {
    const { handlers } = createAuth({
      env: { INKWISE_ENV: "local" },
      getRepo: async () => memoryAuthRepo(),
    });
    const res = await handlers.GET(
      new NextRequest(
        "http://localhost:3000/api/auth/signin?callbackUrl=https%3A%2F%2Fevil.example%2Fsteal",
      ),
    );
    const cookie = res.headers
      .getSetCookie()
      .find((c) => c.startsWith("authjs.callback-url="));
    expect(cookie).toBeDefined();
    expect(decodeURIComponent(cookie!.split(";")[0]!.split("=")[1]!)).toBe(
      "http://localhost:3000/write",
    );
  });
});
