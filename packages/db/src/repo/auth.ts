import { createHash } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { allowedToSend } from "@inkwise/core/auth";
import { newDataKey, type KeyWrapper } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import {
  decideAdmission,
  decideFirstSignIn,
  normaliseEmail,
  type GateConfig,
  type SignupSource,
} from "@inkwise/core/signup";
import {
  account,
  session,
  user,
  userKey,
  verificationToken,
  workspace,
} from "../schema/index.ts";
import { isUuid } from "./cursor.ts";
import { RepoWriteError, sqlState } from "./errors.ts";
import { withSystem, type Database, type Tx } from "./scope.ts";

/**
 * The queries behind the Auth.js adapter (design §3 "Custom adapter", §4 signup gate;
 * Requirements 1.2, 1.4, 1.14, 3.2–3.4, 3.6–3.8, 3.11, 7.9). Every method runs in
 * `withSystem('auth')`. Shapes follow the Auth.js v5 `Adapter` interface in
 * `@auth/core/adapters` (checked: https://github.com/nextauthjs/next-auth/blob/main/packages/core/src/adapters.ts
 * and https://authjs.dev/guides/creating-a-database-adapter), so task 15.1 wraps them
 * without reshaping. The types are declared structurally here; `@inkwise/db` does not
 * depend on Auth.js.
 *
 * Privacy: no email address, token or token hash appears in an error message. Database
 * errors are rethrown as `RepoWriteError` (operation and SQLSTATE only), because Drizzle's
 * own error carries the bound parameters.
 */

/** `AdapterUser` plus the gate fields the proxy needs. */
export interface AuthUser {
  id: string;
  email: string;
  emailVerified: Date | null;
  name: string | null;
  image: string | null;
  waitlisted: boolean;
  signupSource: SignupSource;
}

/** `AdapterSession`. `sessionToken` is the caller's raw token, echoed back; never stored. */
export interface AuthSession {
  sessionToken: string;
  userId: string;
  expires: Date;
}

/** `AdapterAccount`, of which only the provider identity is kept. */
export interface AuthAccountInput {
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
  // OAuth tokens (access_token, refresh_token, id_token, ...) may be present; never stored.
  [extra: string]: unknown;
}

export interface AuthAccount {
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
}

/** `VerificationToken`. `token` arrives already hashed by Auth.js and is stored as given. */
export interface AuthVerificationToken {
  identifier: string;
  token: string;
  expires: Date;
}

export interface CreateUserInput {
  email: string;
  emailVerified?: Date | null;
  name?: string | null;
  image?: string | null;
}

/** Thrown by `createVerificationToken` when 5 unexpired links exist (Requirement 1.14). */
export class MagicLinkRateLimited extends Error {
  override readonly name = "MagicLinkRateLimited";
  readonly code = "RateLimited";
  constructor() {
    super("too many unexpired magic links for this address");
  }
}

export interface AuthRepoDeps {
  /** The environment's KeyWrapper (KMS on staging and production). */
  wrapper: KeyWrapper;
  /** The signup gate config, from `readGateConfig(process.env)`. */
  gate: GateConfig;
  /** Clock for session expiry and the magic-link count; defaults to the system clock. */
  now?: () => Date;
}

export interface AuthRepo {
  createUser(input: CreateUserInput): Promise<AuthUser>;
  getUser(id: string): Promise<AuthUser | null>;
  getUserByEmail(email: string): Promise<AuthUser | null>;
  getUserByAccount(key: {
    provider: string;
    providerAccountId: string;
  }): Promise<AuthUser | null>;
  updateUser(
    patch: Partial<CreateUserInput> & { id: string },
  ): Promise<AuthUser>;
  linkAccount(input: AuthAccountInput): Promise<AuthAccount>;
  createSession(input: AuthSession): Promise<AuthSession>;
  getSessionAndUser(
    sessionToken: string,
  ): Promise<{ session: AuthSession; user: AuthUser } | null>;
  updateSession(
    patch: Partial<AuthSession> & { sessionToken: string },
  ): Promise<AuthSession | null>;
  deleteSession(sessionToken: string): Promise<AuthSession | null>;
  createVerificationToken(
    input: AuthVerificationToken,
  ): Promise<AuthVerificationToken>;
  useVerificationToken(key: {
    identifier: string;
    token: string;
  }): Promise<AuthVerificationToken | null>;
  /**
   * For a waitlisted user's later request (3.7, 3.8): admits them if their email is now
   * allowlisted or their place in join order fits under the cap. Returns whether the user
   * is admitted after the call (`true` for an already admitted user, `false` if missing).
   */
  admitIfRoom(userId: string): Promise<boolean>;
  /** 1-based rank among waitlisted users by `(created_at, id)`; `null` when not waitlisted. */
  waitlistPosition(userId: string): Promise<number | null>;
}

/** The lock every signup-gate decision takes, transaction-scoped (safe under PgBouncer). */
const SIGNUP_GATE_LOCK = sql`select pg_advisory_xact_lock(hashtext('inkwise.signup_gate'))`;

/** sha256 hex of a session token: the only form stored. */
export function sessionTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const userColumns = {
  id: user.id,
  email: user.email,
  emailVerified: user.emailVerified,
  name: user.name,
  image: user.image,
  waitlisted: user.waitlisted,
  signupSource: user.signupSource,
};

type UserRow = {
  id: string;
  email: string;
  emailVerified: Date | null;
  name: string | null;
  image: string | null;
  waitlisted: boolean;
  signupSource: string;
};

const toUser = (r: UserRow): AuthUser => ({
  ...r,
  signupSource: r.signupSource === "allowlist" ? "allowlist" : "open",
});

/** Counted-admitted (the `countsTowardCap` rule in SQL) and waitlisted users. */
async function gateCounts(
  tx: Tx,
): Promise<{ countedAdmitted: number; waitingCount: number }> {
  const [row] = await tx
    .select({
      countedAdmitted: sql<number>`(count(*) filter (where ${user.waitlisted} = false and ${user.seeded} = false and ${user.signupSource} <> 'allowlist'))::int`,
      waitingCount: sql<number>`(count(*) filter (where ${user.waitlisted} = true))::int`,
    })
    .from(user);
  return {
    countedAdmitted: row?.countedAdmitted ?? 0,
    waitingCount: row?.waitingCount ?? 0,
  };
}

export function authRepo(database: Database, deps: AuthRepoDeps): AuthRepo {
  const now = deps.now ?? (() => new Date());

  /** Runs `fn` under the `auth` system purpose; database errors lose their parameters. */
  async function run<T>(
    operation: string,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await withSystem(database, "auth", fn);
    } catch (e) {
      if (e instanceof MagicLinkRateLimited || e instanceof RepoWriteError)
        throw e;
      throw new RepoWriteError(`auth.${operation}`, sqlState(e));
    }
  }

  async function userById(tx: Tx, id: string): Promise<AuthUser | null> {
    const [row] = await tx
      .select(userColumns)
      .from(user)
      .where(eq(user.id, id));
    return row ? toUser(row) : null;
  }

  return {
    async createUser(input) {
      const email = normaliseEmail(input.email);
      const id = uuidv7();
      // Wrap first: a KMS failure (KeysUnavailableError) throws here and nothing is written.
      const dek = newDataKey();
      let wrapped: Awaited<ReturnType<KeyWrapper["wrap"]>>;
      try {
        wrapped = await deps.wrapper.wrap(dek, { userId: id });
      } finally {
        dek.fill(0);
      }
      return run("createUser", async (tx) => {
        await tx.execute(SIGNUP_GATE_LOCK);
        const decision = decideFirstSignIn(
          { email, ...(await gateCounts(tx)) },
          deps.gate,
        );
        const [row] = await tx
          .insert(user)
          .values({
            id,
            userId: id,
            email,
            name: input.name ?? null,
            emailVerified: input.emailVerified ?? null,
            image: input.image ?? null,
            signupSource: decision.source,
            waitlisted: decision.waitlisted,
            admittedAt: decision.waitlisted ? null : sql`now()`,
          })
          .returning(userColumns);
        // No RETURNING: user_key and workspace allow the auth purpose to insert, not read.
        await tx.insert(userKey).values({
          userId: id,
          wrappedDek: wrapped.wrapped,
          kekVersion: wrapped.keyVersion,
        });
        await tx.insert(workspace).values({ id: uuidv7(), userId: id });
        return toUser(row!);
      });
    },

    async getUser(id) {
      if (!isUuid(id)) return null;
      return run("getUser", (tx) => userById(tx, id));
    },

    async getUserByEmail(email) {
      return run("getUserByEmail", async (tx) => {
        const [row] = await tx
          .select(userColumns)
          .from(user)
          .where(eq(user.email, normaliseEmail(email)));
        return row ? toUser(row) : null;
      });
    },

    async getUserByAccount({ provider, providerAccountId }) {
      return run("getUserByAccount", async (tx) => {
        const [row] = await tx
          .select(userColumns)
          .from(account)
          .innerJoin(user, eq(user.id, account.userId))
          .where(
            and(
              eq(account.provider, provider),
              eq(account.providerAccountId, providerAccountId),
            ),
          );
        return row ? toUser(row) : null;
      });
    },

    async updateUser(patch) {
      if (!isUuid(patch.id))
        throw new RepoWriteError("auth.updateUser", undefined, "unknown user");
      return run("updateUser", async (tx) => {
        const set: Partial<typeof user.$inferInsert> = {};
        if (patch.email !== undefined) set.email = normaliseEmail(patch.email);
        if (patch.emailVerified !== undefined)
          set.emailVerified = patch.emailVerified;
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.image !== undefined) set.image = patch.image;
        const [row] =
          Object.keys(set).length === 0
            ? await tx
                .select(userColumns)
                .from(user)
                .where(eq(user.id, patch.id))
            : await tx
                .update(user)
                .set(set)
                .where(eq(user.id, patch.id))
                .returning(userColumns);
        if (!row)
          throw new RepoWriteError(
            "auth.updateUser",
            undefined,
            "unknown user",
          );
        return toUser(row);
      });
    },

    async linkAccount(input) {
      const kept: AuthAccount = {
        userId: input.userId,
        type: input.type,
        provider: input.provider,
        providerAccountId: input.providerAccountId,
      };
      return run("linkAccount", async (tx) => {
        await tx.insert(account).values({ id: uuidv7(), ...kept });
        return kept;
      });
    },

    async createSession({ sessionToken, userId, expires }) {
      return run("createSession", async (tx) => {
        await tx.insert(session).values({
          id: uuidv7(),
          userId,
          sessionTokenHash: sessionTokenHash(sessionToken),
          expires,
        });
        return { sessionToken, userId, expires };
      });
    },

    async getSessionAndUser(sessionToken) {
      return run("getSessionAndUser", async (tx) => {
        const [row] = await tx
          .select({
            s: { userId: session.userId, expires: session.expires },
            u: userColumns,
          })
          .from(session)
          .innerJoin(user, eq(user.id, session.userId))
          .where(
            and(
              eq(session.sessionTokenHash, sessionTokenHash(sessionToken)),
              gt(session.expires, now()),
            ),
          );
        if (!row) return null;
        return { session: { sessionToken, ...row.s }, user: toUser(row.u) };
      });
    },

    async updateSession({ sessionToken, expires }) {
      return run("updateSession", async (tx) => {
        const hash = eq(
          session.sessionTokenHash,
          sessionTokenHash(sessionToken),
        );
        const [row] =
          expires === undefined
            ? await tx
                .select({ userId: session.userId, expires: session.expires })
                .from(session)
                .where(hash)
            : await tx.update(session).set({ expires }).where(hash).returning({
                userId: session.userId,
                expires: session.expires,
              });
        return row ? { sessionToken, ...row } : null;
      });
    },

    async deleteSession(sessionToken) {
      return run("deleteSession", async (tx) => {
        const [row] = await tx
          .delete(session)
          .where(eq(session.sessionTokenHash, sessionTokenHash(sessionToken)))
          .returning({ userId: session.userId, expires: session.expires });
        return row ? { sessionToken, ...row } : null;
      });
    },

    async createVerificationToken({ identifier, token, expires }) {
      const id = normaliseEmail(identifier);
      return run("createVerificationToken", async (tx) => {
        // Serialises sends for one address so two parallel requests can't both pass the count.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('inkwise.magic_link'), hashtext(${id}))`,
        );
        const at = now();
        const live = await tx
          .select({ expires: verificationToken.expires })
          .from(verificationToken)
          .where(
            and(
              eq(verificationToken.identifier, id),
              gt(verificationToken.expires, at),
            ),
          );
        if (
          !allowedToSend(
            live.map((r) => r.expires),
            at,
          )
        )
          throw new MagicLinkRateLimited();
        await tx
          .insert(verificationToken)
          .values({ identifier: id, token, expires });
        return { identifier: id, token, expires };
      });
    },

    async useVerificationToken({ identifier, token }) {
      return run("useVerificationToken", async (tx) => {
        const [row] = await tx
          .delete(verificationToken)
          .where(
            and(
              eq(verificationToken.identifier, normaliseEmail(identifier)),
              eq(verificationToken.token, token),
            ),
          )
          .returning({
            identifier: verificationToken.identifier,
            token: verificationToken.token,
            expires: verificationToken.expires,
          });
        return row ?? null;
      });
    },

    async admitIfRoom(userId) {
      if (!isUuid(userId)) return false;
      return run("admitIfRoom", async (tx) => {
        await tx.execute(SIGNUP_GATE_LOCK);
        const [u] = await tx
          .select({ email: user.email, waitlisted: user.waitlisted })
          .from(user)
          .where(eq(user.id, userId));
        if (!u) return false;
        if (!u.waitlisted) return true;
        const position = (await waitlistRank(tx, userId))!;
        const { countedAdmitted } = await gateCounts(tx);
        if (
          !decideAdmission(
            { email: u.email, position, countedAdmitted },
            deps.gate,
          )
        ) {
          return false;
        }
        const allowlisted = deps.gate.allowlist.has(normaliseEmail(u.email));
        await tx
          .update(user)
          .set({
            waitlisted: false,
            admittedAt: sql`now()`,
            ...(allowlisted ? { signupSource: "allowlist" } : {}),
          })
          .where(eq(user.id, userId));
        return true;
      });
    },

    async waitlistPosition(userId) {
      if (!isUuid(userId)) return null;
      return run("waitlistPosition", (tx) => waitlistRank(tx, userId));
    },
  };
}

/** The user's 1-based rank among waitlisted users by `(created_at, id)`, or null. */
async function waitlistRank(tx: Tx, userId: string): Promise<number | null> {
  const [me] = await tx
    .select({ waitlisted: user.waitlisted })
    .from(user)
    .where(eq(user.id, userId));
  if (!me?.waitlisted) return null;
  // Compared in SQL against the row itself, so created_at keeps its microseconds.
  const [row] = await tx
    .select({ position: sql<number>`count(*)::int` })
    .from(user)
    .where(
      and(
        eq(user.waitlisted, true),
        sql`(${user.createdAt}, ${user.id}) <= (select u.created_at, u.id from "user" u where u.id = ${userId})`,
      ),
    );
  return row?.position ?? null;
}
