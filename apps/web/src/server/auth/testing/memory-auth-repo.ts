import type {
  AuthAccount,
  AuthRepo,
  AuthSession,
  AuthUser,
  AuthVerificationToken,
} from "@inkwise/db";

/**
 * An in-memory stand-in for `authRepo` from @inkwise/db, for tests of the Auth.js wiring.
 * It fakes the dependency (the database repository), not the adapter or the config under
 * test. It records every call by method name so tests can check the mapping. The real
 * repository is tested against Postgres in packages/db/src/repo/auth.test.ts.
 */
export interface MemoryAuthRepo extends AuthRepo {
  calls: Array<{ method: keyof AuthRepo; args: unknown[] }>;
  users: Map<string, AuthUser>;
  sessions: Map<string, AuthSession>;
  /**
   * Places under the cap that `admitIfRoom` may hand to waitlisted users (in place of the
   * real repo's cap-and-allowlist rule). 0 by default: nobody is admitted.
   */
  room: { places: number };
}

export function memoryAuthRepo(
  now: () => Date = () => new Date(),
): MemoryAuthRepo {
  const calls: MemoryAuthRepo["calls"] = [];
  const users = new Map<string, AuthUser>();
  const accounts: AuthAccount[] = [];
  const sessions = new Map<string, AuthSession>();
  const tokens: AuthVerificationToken[] = [];
  const room = { places: 0 };
  let nextId = 1;

  const record = (method: keyof AuthRepo, ...args: unknown[]) => {
    calls.push({ method, args });
  };

  return {
    calls,
    users,
    sessions,
    room,
    async createUser(input) {
      record("createUser", input);
      const id = `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`;
      const u: AuthUser = {
        id,
        email: input.email.toLowerCase(),
        emailVerified: input.emailVerified ?? null,
        name: input.name ?? null,
        image: input.image ?? null,
        waitlisted: false,
        signupSource: "open",
      };
      users.set(id, u);
      return u;
    },
    async getUser(id) {
      record("getUser", id);
      return users.get(id) ?? null;
    },
    async getUserByEmail(email) {
      record("getUserByEmail", email);
      return (
        [...users.values()].find((u) => u.email === email.toLowerCase()) ?? null
      );
    },
    async getUserByAccount(key) {
      record("getUserByAccount", key);
      const a = accounts.find(
        (x) =>
          x.provider === key.provider &&
          x.providerAccountId === key.providerAccountId,
      );
      return a ? (users.get(a.userId) ?? null) : null;
    },
    async updateUser(patch) {
      record("updateUser", patch);
      const u = users.get(patch.id);
      if (!u) throw new Error("unknown user");
      const next = { ...u, ...patch };
      users.set(u.id, next);
      return next;
    },
    async linkAccount(input) {
      record("linkAccount", input);
      const kept: AuthAccount = {
        userId: input.userId,
        type: input.type,
        provider: input.provider,
        providerAccountId: input.providerAccountId,
      };
      accounts.push(kept);
      return kept;
    },
    async createSession(s) {
      record("createSession", s);
      sessions.set(s.sessionToken, s);
      return s;
    },
    async getSessionAndUser(token) {
      record("getSessionAndUser", token);
      const s = sessions.get(token);
      if (!s || s.expires <= now()) return null;
      const u = users.get(s.userId);
      return u ? { session: s, user: u } : null;
    },
    async updateSession(patch) {
      record("updateSession", patch);
      const s = sessions.get(patch.sessionToken);
      if (!s) return null;
      const next = {
        ...s,
        ...(patch.expires ? { expires: patch.expires } : {}),
      };
      sessions.set(s.sessionToken, next);
      return next;
    },
    async deleteSession(token) {
      record("deleteSession", token);
      const s = sessions.get(token) ?? null;
      sessions.delete(token);
      return s;
    },
    async createVerificationToken(t) {
      record("createVerificationToken", t);
      tokens.push(t);
      return t;
    },
    async useVerificationToken(key) {
      record("useVerificationToken", key);
      const i = tokens.findIndex(
        (t) => t.identifier === key.identifier && t.token === key.token,
      );
      return i === -1 ? null : tokens.splice(i, 1)[0]!;
    },
    async admitIfRoom(userId) {
      record("admitIfRoom", userId);
      const u = users.get(userId);
      if (!u) return false;
      if (!u.waitlisted) return true;
      if (room.places <= 0) return false;
      room.places -= 1;
      users.set(userId, { ...u, waitlisted: false });
      return true;
    },
    async waitlistPosition(userId) {
      record("waitlistPosition", userId);
      const waiting = [...users.values()].filter((u) => u.waitlisted);
      const i = waiting.findIndex((u) => u.id === userId);
      return i === -1 ? null : i + 1;
    },
  };
}
