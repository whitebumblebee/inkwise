import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authConfig, createAuth } from "./config.ts";
import { googleVerifiedEmailOnly } from "./google.ts";
import { memoryAuthRepo } from "./testing/memory-auth-repo.ts";

// Requirements 1.2, 1.5, 2.5 (design §3): the Auth.js config Inkwise runs with.
const deps = (env: Record<string, string | undefined> = { INKWISE_ENV: "local" }) => ({
  env,
  getRepo: async () => memoryAuthRepo(),
});

describe("authConfig", () => {
  it("offers Google with same-email linking on", () => {
    const providers = authConfig(deps()).providers.map((p) => (typeof p === "function" ? p() : p));
    const google = providers.find((p) => p.id === "google");
    expect(google).toBeDefined();
    expect(google!.type).toBe("oidc");
    expect((google as { options?: { allowDangerousEmailAccountLinking?: boolean } }).options
      ?.allowDangerousEmailAccountLinking).toBe(true);
  });

  it("wires the verified-email check as the signIn callback", () => {
    expect(authConfig(deps()).callbacks?.signIn).toBe(googleVerifiedEmailOnly);
  });

  it("trusts the forwarded host (Cloud Run) and keeps sessions in the database", () => {
    const config = authConfig(deps());
    expect(config.trustHost).toBe(true);
    expect(config.session).toEqual({ strategy: "database", maxAge: 30 * 24 * 3600, updateAge: 24 * 3600 });
    expect(config.adapter).toBeDefined();
  });

  it("sends Auth.js pages to the Inkwise sign-in screens", () => {
    expect(authConfig(deps()).pages).toEqual({
      signIn: "/sign-in",
      verifyRequest: "/sign-in/check-email",
      error: "/sign-in",
    });
  });

  it.each([
    ["staging", true],
    ["production", true],
    ["local", undefined],
    [undefined, undefined],
  ])("INKWISE_ENV=%s sets useSecureCookies to %s", (env, expected) => {
    expect(authConfig(deps({ INKWISE_ENV: env })).useSecureCookies).toBe(expected);
  });

  it("does not touch the repository while building the config", () => {
    let loads = 0;
    authConfig({ env: { INKWISE_ENV: "local" }, getRepo: async () => (loads++, memoryAuthRepo()) });
    expect(loads).toBe(0);
  });
});

describe("the real Auth.js handler with this config", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "test-only-secret-not-used-anywhere-else-0123456789");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lists Google at /api/auth/providers", async () => {
    const { handlers } = createAuth(deps());
    const res = await handlers.GET(new NextRequest("http://localhost:3000/api/auth/providers"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, { id: string; type: string }>;
    expect(body.google).toMatchObject({ id: "google", type: "oidc" });
  });
});
