import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "./config.ts";
import { memoryAuthRepo } from "./testing/memory-auth-repo.ts";

// Requirement 2.5: session tokens live only in cookies that are HttpOnly, SameSite=Lax, and
// Secure outside local development. The real Auth.js handler runs with Inkwise's config; only
// the database repository is replaced by an in-memory one.
const DAY = 24 * 3600 * 1000;

async function sessionCookie(opts: { env: string; url: string; cookieName: string }) {
  const repo = memoryAuthRepo();
  const user = await repo.createUser({ email: "writer@example.com" });
  await repo.createSession({
    sessionToken: "session-token-value",
    userId: user.id,
    expires: new Date(Date.now() + 30 * DAY),
  });
  const { handlers } = createAuth({ env: { INKWISE_ENV: opts.env }, getRepo: async () => repo });
  const res = await handlers.GET(
    new NextRequest(`${opts.url}/api/auth/session`, {
      headers: { cookie: `${opts.cookieName}=session-token-value` },
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user?: { email?: string } } | null;
  expect(body?.user?.email).toBe("writer@example.com");
  const cookies = res.headers.getSetCookie();
  const session = cookies.find((c) => c.startsWith(`${opts.cookieName}=`));
  expect(session, `Set-Cookie: ${cookies.map((c) => c.split("=")[0]).join(", ")}`).toBeDefined();
  return { cookie: session!, all: cookies };
}

describe("the session cookie", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "test-only-secret-not-used-anywhere-else-0123456789");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["staging", "production"])(
    "is __Secure-, HttpOnly, SameSite=Lax and Secure in %s",
    async (env) => {
      const { cookie } = await sessionCookie({
        env,
        url: "https://app.example.test",
        cookieName: "__Secure-authjs.session-token",
      });
      expect(cookie).toMatch(/;\s*HttpOnly(;|$)/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax(;|$)/i);
      expect(cookie).toMatch(/;\s*Secure(;|$)/i);
      expect(cookie).toMatch(/;\s*Path=\/(;|$)/i);
    },
  );

  it("stays Secure on staging even if the container sees plain HTTP", async () => {
    const { cookie } = await sessionCookie({
      env: "staging",
      url: "http://inkwise-web.internal:8080",
      cookieName: "__Secure-authjs.session-token",
    });
    expect(cookie).toMatch(/;\s*Secure(;|$)/i);
  });

  it("is HttpOnly and SameSite=Lax but not Secure on local http", async () => {
    const { cookie, all } = await sessionCookie({
      env: "local",
      url: "http://localhost:3000",
      cookieName: "authjs.session-token",
    });
    expect(cookie).toMatch(/;\s*HttpOnly(;|$)/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax(;|$)/i);
    expect(cookie).not.toMatch(/;\s*Secure(;|$)/i);
    expect(all.some((c) => c.startsWith("__Secure-"))).toBe(false);
  });
});
