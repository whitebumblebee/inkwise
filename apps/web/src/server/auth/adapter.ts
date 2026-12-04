import "server-only";
import type { Adapter } from "next-auth/adapters";
import {
  selectKeyWrapper,
  type KeyWrapper,
  type KeyWrapperEnv,
} from "@inkwise/core/crypto";
import { readGateConfig, type GateConfig } from "@inkwise/core/signup";
import {
  assertRuntimeRole,
  authRepo,
  connect,
  createPool,
  type AuthRepo,
  type AuthRepoDeps,
  type CreateUserInput,
  type Database,
} from "@inkwise/db";

/**
 * The Auth.js adapter (design §3 "Custom adapter"). Every method forwards to `authRepo`
 * in @inkwise/db, whose shapes mirror the Auth.js v5 `Adapter` interface
 * (`@auth/core/adapters`, checked in the installed @auth/core 0.41.3 and on
 * authjs.dev/guides/creating-a-database-adapter). The repo runs each query under the
 * `auth` system purpose, runs the signup gate inside `createUser`, keeps only the provider
 * identity from `linkAccount`, and stores session tokens hashed.
 *
 * `createUser` ignores the id Auth.js generates: the repo assigns a UUIDv7 and Auth.js uses
 * the returned user's id from then on (`handle-login.js` reads `user.id` after the call).
 * `deleteUser` and `unlinkAccount` are optional in Auth.js and not offered: account deletion
 * goes through the Account_Deleter (task 14), never through Auth.js.
 */
export function inkwiseAdapter(getRepo: () => Promise<AuthRepo>): Adapter {
  return {
    async createUser({ email, emailVerified, name, image }) {
      return (await getRepo()).createUser({
        email,
        emailVerified: emailVerified ?? null,
        name: name ?? null,
        image: image ?? null,
      });
    },
    async getUser(id) {
      return (await getRepo()).getUser(id);
    },
    async getUserByEmail(email) {
      return (await getRepo()).getUserByEmail(email);
    },
    async getUserByAccount({ provider, providerAccountId }) {
      return (await getRepo()).getUserByAccount({
        provider,
        providerAccountId,
      });
    },
    async updateUser({ id, email, emailVerified, name, image }) {
      const patch: Partial<CreateUserInput> & { id: string } = { id };
      if (email !== undefined) patch.email = email;
      if (emailVerified !== undefined) patch.emailVerified = emailVerified;
      if (name !== undefined) patch.name = name;
      if (image !== undefined) patch.image = image;
      return (await getRepo()).updateUser(patch);
    },
    async linkAccount(account) {
      // The repo drops the OAuth tokens; Auth.js ignores the return value.
      await (await getRepo()).linkAccount(account);
    },
    async createSession(session) {
      return (await getRepo()).createSession(session);
    },
    async getSessionAndUser(sessionToken) {
      return (await getRepo()).getSessionAndUser(sessionToken);
    },
    async updateSession(session) {
      return (await getRepo()).updateSession(session);
    },
    async deleteSession(sessionToken) {
      return (await getRepo()).deleteSession(sessionToken);
    },
    async createVerificationToken(token) {
      // Throws MagicLinkRateLimited at 5 live links (Requirement 1.14); task 15.3 maps it.
      return (await getRepo()).createVerificationToken(token);
    },
    async useVerificationToken(key) {
      return (await getRepo()).useVerificationToken(key);
    },
  };
}

type EnvVars = Record<string, string | undefined>;
const DEPLOYED = new Set(["staging", "production"]);

/** What the loader needs from the outside world; tests inject stand-ins. */
export interface AuthRepoFactories<P extends { end(): Promise<void> }> {
  createPool(env: EnvVars): P;
  connect(pool: P): Database;
  assertRuntimeRole(pool: P, env: { INKWISE_ENV?: string }): Promise<void>;
  selectKeyWrapper(env: KeyWrapperEnv): KeyWrapper;
  readGateConfig(env: EnvVars): GateConfig;
  authRepo(database: Database, deps: AuthRepoDeps): AuthRepo;
}

type RuntimePool = ReturnType<typeof createPool>;

const defaultFactories: AuthRepoFactories<RuntimePool> = {
  createPool,
  connect,
  assertRuntimeRole: (pool, env) => assertRuntimeRole(pool, env),
  selectKeyWrapper,
  readGateConfig,
  authRepo,
};

/**
 * Returns a function that builds the auth repository on first call and then returns the
 * same one (the pattern of src/server/ai.ts). Nothing runs at import, so `next build` opens
 * no connection and needs no env vars. The key wrapper and gate config are read before the
 * pool opens, so a bad config fails without a connection. A failed start closes the pool and
 * is retried on the next call.
 */
export function createAuthRepoLoader<P extends { end(): Promise<void> }>(
  env: EnvVars,
  f: AuthRepoFactories<P>,
): () => Promise<AuthRepo> {
  let pending: Promise<AuthRepo> | undefined;
  const build = async (): Promise<AuthRepo> => {
    const wrapper = f.selectKeyWrapper(env);
    const gate = f.readGateConfig(env);
    const pool = f.createPool(env);
    try {
      const inkwiseEnv = env.INKWISE_ENV;
      if (inkwiseEnv !== undefined && DEPLOYED.has(inkwiseEnv)) {
        await f.assertRuntimeRole(pool, { INKWISE_ENV: inkwiseEnv });
      }
      return f.authRepo(f.connect(pool), { wrapper, gate });
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw error;
    }
  };
  return () => {
    pending ??= build().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** The process-wide auth repository for the Auth.js config. */
export const getAuthRepo = createAuthRepoLoader(process.env, defaultFactories);
