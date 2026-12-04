import { describe, expect, it } from "vitest";
import { KeysUnavailableError } from "@inkwise/core/crypto";
import {
  pageRedirect,
  parseCookieHeader,
  requireViewerFrom,
  resolveViewer,
  withViewer,
  type Viewer,
} from "./guard.ts";
import { memoryAuthRepo, type MemoryAuthRepo } from "./testing/memory-auth-repo.ts";

// Design §3 "Guarding pages and APIs"; Requirements 2.2–2.4, 3.5, 3.7, 3.8, 7.9.
const HOUR = 3600 * 1000;
const LIVE = "live-token";
const OLD = "expired-token";

async function setup(opts: { waitlisted?: boolean } = {}) {
  const repo = memoryAuthRepo();
  const created = await repo.createUser({ email: "writer@example.com" });
  repo.users.set(created.id, { ...created, waitlisted: opts.waitlisted ?? false });
  await repo.createSession({ sessionToken: LIVE, userId: created.id, expires: new Date(Date.now() + HOUR) });
  await repo.createSession({ sessionToken: OLD, userId: created.id, expires: new Date(Date.now() - HOUR) });
  return { repo, userId: created.id };
}

const jar = (cookie: string) => parseCookieHeader(cookie);

describe("resolveViewer", () => {
  it("is anon without a session cookie, and never reads the database", async () => {
    const { repo } = await setup();
    repo.calls.length = 0;
    expect(await resolveViewer(jar("theme=dark"), repo)).toEqual({ state: "anon" });
    expect(await resolveViewer(jar("authjs.session-token="), repo)).toEqual({ state: "anon" });
    expect(repo.calls).toEqual([]);
  });

  it("is expired when the cookie's session has expired or is gone", async () => {
    const { repo } = await setup();
    expect(await resolveViewer(jar(`authjs.session-token=${OLD}`), repo)).toEqual({ state: "expired" });
    expect(await resolveViewer(jar("__Secure-authjs.session-token=deleted-or-forged"), repo)).toEqual({
      state: "expired",
    });
  });

  it("is admitted for a live session, from either cookie name", async () => {
    const { repo, userId } = await setup();
    const admitted = { state: "admitted", userId, email: "writer@example.com" };
    expect(await resolveViewer(jar(`authjs.session-token=${LIVE}`), repo)).toEqual(admitted);
    expect(await resolveViewer(jar(`__Secure-authjs.session-token=${LIVE}`), repo)).toEqual(admitted);
    expect(repo.calls.some((c) => c.method === "admitIfRoom")).toBe(false);
  });

  it("stays waitlisted while there is no room", async () => {
    const { repo, userId } = await setup({ waitlisted: true });
    expect(await resolveViewer(jar(`authjs.session-token=${LIVE}`), repo)).toEqual({
      state: "waitlisted",
      userId,
      email: "writer@example.com",
    });
    expect(repo.calls.filter((c) => c.method === "admitIfRoom")).toEqual([
      { method: "admitIfRoom", args: [userId] },
    ]);
  });

  it("admits a waitlisted user on this request once there is room (3.7, 3.8)", async () => {
    const { repo, userId } = await setup({ waitlisted: true });
    repo.room.places = 1;
    expect(await resolveViewer(jar(`authjs.session-token=${LIVE}`), repo)).toEqual({
      state: "admitted",
      userId,
      email: "writer@example.com",
    });
    expect(repo.users.get(userId)?.waitlisted).toBe(false);
  });
});

describe("pageRedirect and requireViewerFrom", () => {
  const admitted: Viewer = { state: "admitted", userId: "u1", email: "a@example.com" };
  const waitlisted: Viewer = { state: "waitlisted", userId: "u2", email: "b@example.com" };

  it.each([
    [{ state: "anon" } as Viewer, "/write/abc?tab=history", "/sign-in?next=%2Fwrite%2Fabc%3Ftab%3Dhistory"],
    [
      { state: "expired" } as Viewer,
      "/write/abc",
      "/sign-in?reason=expired&next=%2Fwrite%2Fabc",
    ],
    [{ state: "anon" } as Viewer, "https://evil.example/", "/sign-in?next=%2Fwrite"],
    [waitlisted, "/write", "/waitlist"],
    [admitted, "/write", null],
  ])("%j at %s goes to %s", (viewer, path, expected) => {
    expect(pageRedirect(viewer, path)).toBe(expected);
  });

  it("lets a waitlisted user see the pages that allow it", () => {
    expect(pageRedirect(waitlisted, "/waitlist", { allowWaitlisted: true })).toBeNull();
    expect(requireViewerFrom(waitlisted, "/waitlist", { allowWaitlisted: true })).toBe(waitlisted);
  });

  it("returns the admitted viewer", () => {
    expect(requireViewerFrom(admitted, "/write")).toBe(admitted);
  });

  it.each([
    [{ state: "anon" } as Viewer, "/sign-in?next=%2Fsettings%2Faccount"],
    [{ state: "expired" } as Viewer, "/sign-in?reason=expired&next=%2Fsettings%2Faccount"],
    [waitlisted, "/waitlist"],
  ])("redirects %j through Next.js redirect()", (viewer, target) => {
    let thrown: unknown;
    try {
      requireViewerFrom(viewer, "/settings/account");
    } catch (error) {
      thrown = error;
    }
    // next/navigation's redirect() throws an error whose digest carries the target.
    expect((thrown as { digest?: string } | undefined)?.digest).toMatch(
      new RegExp(`^NEXT_REDIRECT;replace;${target.replace(/[?.]/g, "\\$&")};307;`),
    );
  });
});

describe("withViewer", () => {
  const call = (repo: MemoryAuthRepo, cookie: string | null, allowWaitlisted = false) => {
    const handler = async (_req: Request, _ctx: { params: Promise<object> }, viewer: { userId: string }) =>
      Response.json({ ok: true, userId: viewer.userId });
    const route = allowWaitlisted
      ? withViewer(handler, { getRepo: async () => repo, allowWaitlisted: true })
      : withViewer(handler, { getRepo: async () => repo });
    const headers: Record<string, string> = cookie === null ? {} : { cookie };
    return route(new Request("http://localhost:3000/api/documents", { headers }), { params: Promise.resolve({}) });
  };

  it.each([
    ["no cookie", null],
    ["an expired session", `authjs.session-token=${OLD}`],
  ])("answers 401 session_expired for %s", async (_label, cookie) => {
    const { repo } = await setup();
    const res = await call(repo, cookie);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "session_expired" });
  });

  it("answers 403 waitlisted for a waitlisted user", async () => {
    const { repo } = await setup({ waitlisted: true });
    const res = await call(repo, `authjs.session-token=${LIVE}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "waitlisted" });
  });

  it("lets a waitlisted user through when the route allows it", async () => {
    const { repo, userId } = await setup({ waitlisted: true });
    const res = await call(repo, `authjs.session-token=${LIVE}`, true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, userId });
  });

  it("admits a waitlisted user with room and runs the handler", async () => {
    const { repo, userId } = await setup({ waitlisted: true });
    repo.room.places = 1;
    const res = await call(repo, `authjs.session-token=${LIVE}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, userId });
  });

  it("passes the admitted viewer to the handler", async () => {
    const { repo, userId } = await setup();
    const res = await call(repo, `theme=dark; authjs.session-token=${LIVE}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, userId });
  });

  it("maps KeysUnavailableError from the handler to 503 keys_unavailable", async () => {
    const { repo } = await setup();
    const route = withViewer(
      async () => {
        throw new KeysUnavailableError("unavailable", "unwrap", 14);
      },
      { getRepo: async () => repo },
    );
    const res = await route(
      new Request("http://localhost:3000/api/documents", { headers: { cookie: `authjs.session-token=${LIVE}` } }),
      {},
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "keys_unavailable" });
  });

  it("answers 500 internal_error when the session lookup itself fails", async () => {
    const { repo } = await setup();
    repo.getSessionAndUser = async () => {
      throw new Error("connection reset while reading writer@example.com");
    };
    const res = await call(repo, `authjs.session-token=${LIVE}`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "internal_error" });
    expect(text).not.toContain("writer@example.com");
  });
});
