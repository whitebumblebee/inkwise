import type { AuthRepo, Database } from "@inkwise/db";
import type { GateConfig } from "@inkwise/core/signup";
import type { KeyWrapper } from "@inkwise/core/crypto";
import { describe, expect, it } from "vitest";
import {
  createAuthRepoLoader,
  inkwiseAdapter,
  type AuthRepoFactories,
} from "./adapter.ts";
import { memoryAuthRepo } from "./testing/memory-auth-repo.ts";

const expires = new Date("2026-12-31T00:00:00Z");

function setup() {
  const repo = memoryAuthRepo(() => new Date("2026-12-01T00:00:00Z"));
  const adapter = inkwiseAdapter(async () => repo);
  return { repo, adapter };
}

describe("inkwiseAdapter", () => {
  it("createUser passes only the profile fields and returns the repo's own id", async () => {
    const { repo, adapter } = setup();
    const created = await adapter.createUser!({
      id: "auth-js-random-id",
      email: "Writer@Example.com",
      emailVerified: null,
      name: "Asha",
      image: "https://lh3.googleusercontent.com/a/x",
    });
    expect(repo.calls).toEqual([
      {
        method: "createUser",
        args: [
          {
            email: "Writer@Example.com",
            emailVerified: null,
            name: "Asha",
            image: "https://lh3.googleusercontent.com/a/x",
          },
        ],
      },
    ]);
    expect(created.id).not.toBe("auth-js-random-id");
    expect(created.id).toBe([...repo.users.keys()][0]);
    expect(created.email).toBe("writer@example.com");
  });

  it("updateUser sends the id and only the fields Auth.js set", async () => {
    const { repo, adapter } = setup();
    const u = await adapter.createUser!({
      id: "x",
      email: "a@example.com",
      emailVerified: null,
    });
    const when = new Date("2026-12-02T00:00:00Z");
    await adapter.updateUser!({ id: u.id, emailVerified: when });
    expect(repo.calls.at(-1)).toEqual({
      method: "updateUser",
      args: [{ id: u.id, emailVerified: when }],
    });
  });

  it("maps the lookups onto getUser, getUserByEmail and getUserByAccount", async () => {
    const { repo, adapter } = setup();
    const u = await adapter.createUser!({
      id: "x",
      email: "a@example.com",
      emailVerified: null,
    });
    await adapter.linkAccount!({
      userId: u.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "sub-1",
      access_token: "never-stored",
      id_token: "never-stored",
    });
    expect((await adapter.getUser!(u.id))?.id).toBe(u.id);
    expect((await adapter.getUserByEmail!("a@example.com"))?.id).toBe(u.id);
    expect(
      (
        await adapter.getUserByAccount!({
          provider: "google",
          providerAccountId: "sub-1",
        })
      )?.id,
    ).toBe(u.id);
    expect(repo.calls.map((c) => c.method)).toEqual([
      "createUser",
      "linkAccount",
      "getUser",
      "getUserByEmail",
      "getUserByAccount",
    ]);
    // The repo decides what is stored; the adapter hands the account over unchanged.
    expect(repo.calls[1]!.args[0]).toMatchObject({
      provider: "google",
      providerAccountId: "sub-1",
    });
  });

  it("maps the session methods one to one", async () => {
    const { repo, adapter } = setup();
    const u = await adapter.createUser!({
      id: "x",
      email: "a@example.com",
      emailVerified: null,
    });
    const s = await adapter.createSession!({
      sessionToken: "tok",
      userId: u.id,
      expires,
    });
    expect(s).toEqual({ sessionToken: "tok", userId: u.id, expires });
    expect((await adapter.getSessionAndUser!("tok"))?.user.id).toBe(u.id);
    const later = new Date("2027-01-30T00:00:00Z");
    expect(
      await adapter.updateSession!({ sessionToken: "tok", expires: later }),
    ).toEqual({
      sessionToken: "tok",
      userId: u.id,
      expires: later,
    });
    expect(await adapter.deleteSession!("tok")).toMatchObject({
      sessionToken: "tok",
    });
    expect(await adapter.getSessionAndUser!("tok")).toBeNull();
    expect(repo.calls.map((c) => c.method).slice(1)).toEqual([
      "createSession",
      "getSessionAndUser",
      "updateSession",
      "deleteSession",
      "getSessionAndUser",
    ]);
  });

  it("maps the verification-token methods and makes a link single-use", async () => {
    const { repo, adapter } = setup();
    const t = { identifier: "a@example.com", token: "hashed", expires };
    expect(await adapter.createVerificationToken!(t)).toEqual(t);
    expect(
      await adapter.useVerificationToken!({
        identifier: t.identifier,
        token: t.token,
      }),
    ).toEqual(t);
    expect(
      await adapter.useVerificationToken!({
        identifier: t.identifier,
        token: t.token,
      }),
    ).toBeNull();
    expect(repo.calls.map((c) => c.method)).toEqual([
      "createVerificationToken",
      "useVerificationToken",
      "useVerificationToken",
    ]);
  });

  it("lets repo errors through unchanged, so Auth.js reports them as adapter errors", async () => {
    const failing = { ...memoryAuthRepo() } as AuthRepo;
    const boom = new Error("repo down");
    failing.getUserByEmail = async () => {
      throw boom;
    };
    const adapter = inkwiseAdapter(async () => failing);
    await expect(adapter.getUserByEmail!("a@example.com")).rejects.toBe(boom);
  });
});

describe("createAuthRepoLoader", () => {
  const wrapper = {} as KeyWrapper;
  const gate: GateConfig = { cap: 200, allowlist: new Set<string>() };

  function factories(
    overrides: Partial<AuthRepoFactories<{ end(): Promise<void> }>> = {},
  ) {
    const calls: string[] = [];
    const pool = {
      end: async () => {
        calls.push("end");
      },
    };
    const f: AuthRepoFactories<typeof pool> = {
      createPool: () => {
        calls.push("createPool");
        return pool;
      },
      connect: () => {
        calls.push("connect");
        return {} as Database;
      },
      assertRuntimeRole: async () => {
        calls.push("assertRuntimeRole");
      },
      selectKeyWrapper: () => {
        calls.push("selectKeyWrapper");
        return wrapper;
      },
      readGateConfig: () => {
        calls.push("readGateConfig");
        return gate;
      },
      authRepo: (_db, deps) => {
        calls.push("authRepo");
        expect(deps.wrapper).toBe(wrapper);
        expect(deps.gate).toBe(gate);
        return memoryAuthRepo();
      },
      ...overrides,
    };
    return { f, calls };
  }

  it("does nothing until first use, then builds once", async () => {
    const { f, calls } = factories();
    const load = createAuthRepoLoader({ INKWISE_ENV: "local" }, f);
    expect(calls).toEqual([]);
    const a = await load();
    const b = await load();
    expect(a).toBe(b);
    expect(calls).toEqual([
      "selectKeyWrapper",
      "readGateConfig",
      "createPool",
      "connect",
      "authRepo",
    ]);
  });

  it.each(["staging", "production"])(
    "checks the runtime role in %s",
    async (env) => {
      const { f, calls } = factories();
      await createAuthRepoLoader({ INKWISE_ENV: env }, f)();
      expect(calls).toContain("assertRuntimeRole");
    },
  );

  it("closes the pool when start-up fails and retries on the next call", async () => {
    let fail = true;
    const { f, calls } = factories({
      assertRuntimeRole: async () => {
        if (fail) throw new Error("unsafe role");
      },
    });
    const load = createAuthRepoLoader({ INKWISE_ENV: "staging" }, f);
    await expect(load()).rejects.toThrow("unsafe role");
    expect(calls).toContain("end");
    fail = false;
    await expect(load()).resolves.toBeDefined();
  });

  it("opens no pool when the key wrapper can't be chosen", async () => {
    const { f, calls } = factories({
      selectKeyWrapper: () => {
        throw new Error("LocalKeyWrapper is for local development only");
      },
    });
    await expect(
      createAuthRepoLoader({ INKWISE_ENV: "staging" }, f)(),
    ).rejects.toThrow(/local/);
    expect(calls).not.toContain("createPool");
  });
});
