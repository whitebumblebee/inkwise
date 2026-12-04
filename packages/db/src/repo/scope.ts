import { eq, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { KeyWrapper } from "@inkwise/core/crypto";
import type * as schema from "../schema/index.ts";
import { userKey } from "../schema/index.ts";
import { accountRepo, type AccountRepo } from "./account.ts";
import { createCodec, type FieldCodec } from "./codec.ts";
import { isUuid } from "./cursor.ts";
import { booksRepo, type BooksRepo } from "./books.ts";
import { documentsRepo, type DocumentsRepo } from "./documents.ts";
import { KeySource } from "./keys.ts";
import { profilesRepo, type ProfilesRepo } from "./profiles.ts";
import { revisionsRepo, type RevisionsRepo } from "./revisions.ts";
import { skillStatesRepo, type SkillStatesRepo } from "./skill-states.ts";
import { suggestionsRepo, type SuggestionsRepo } from "./suggestions.ts";
import { usageReadRepo, type UsageReadRepo } from "./usage-read.ts";

/** A Drizzle database on node-postgres (runtime) or PGlite (tests). */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What a repository gets for one scope: the transaction, the user, and the field codec. */
export interface ScopeContext {
  tx: Tx;
  userId: string;
  /** The user's codec; unwraps the data key on first use (at most once per KeySource). */
  codec(): Promise<FieldCodec>;
}

export interface UserRepo {
  documents: DocumentsRepo;
  books: BooksRepo;
  revisions: RevisionsRepo;
  suggestions: SuggestionsRepo;
  profiles: ProfilesRepo;
  skillStates: SkillStatesRepo;
  usage: UsageReadRepo;
  account: AccountRepo;
}

export interface Db {
  /**
   * Runs `fn` in a transaction scoped to one user (Requirement 6.1): the first statement is
   * `set_config('app.user_id', $1, true)` (transaction-local, safe under PgBouncer
   * transaction mode), and every repository method also filters on `user_id`. Pass the
   * request's `keys` to share one unwrapped data key across scopes; without it, the scope
   * makes its own KeySource and zero-fills it when the scope ends.
   */
  forUser<T>(
    userId: string,
    fn: (repo: UserRepo) => Promise<T>,
    opts?: { keys?: KeySource },
  ): Promise<T>;
}

export function createDb(
  database: Database,
  deps: { wrapper: KeyWrapper },
): Db {
  return {
    async forUser(userId, fn, opts) {
      if (!isUuid(userId)) throw new Error("userId must be a UUID");
      const keys = opts?.keys ?? new KeySource(deps.wrapper);
      try {
        return await database.transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('app.user_id', ${userId}, true)`,
          );
          let codec: Promise<FieldCodec> | undefined;
          const ctx: ScopeContext = {
            tx,
            userId,
            codec: () =>
              (codec ??= keys
                .dataKey(userId, async () => {
                  const [row] = await tx
                    .select({
                      wrapped: userKey.wrappedDek,
                      keyVersion: userKey.kekVersion,
                    })
                    .from(userKey)
                    .where(eq(userKey.userId, userId));
                  return row ?? null;
                })
                .then((dek) => createCodec(dek, userId))),
          };
          return fn({
            documents: documentsRepo(ctx),
            books: booksRepo(ctx),
            revisions: revisionsRepo(ctx),
            suggestions: suggestionsRepo(ctx),
            profiles: profilesRepo(ctx),
            skillStates: skillStatesRepo(ctx),
            usage: usageReadRepo(ctx),
            account: accountRepo(ctx),
          });
        });
      } finally {
        if (!opts?.keys) keys.close();
      }
    },
  };
}

export type SystemPurpose = "auth" | "budget" | "usage";

/**
 * Internal: a transaction with `app.system` set (transaction-local) for the system policies
 * in schema/rls.ts. Only repo/auth.ts, repo/budget.ts and repo/usage.ts may import it; a
 * test fails if it appears anywhere else. `purpose` is a closed union, never user input.
 */
export async function withSystem<T>(
  database: Database,
  purpose: SystemPurpose,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.system', ${purpose}, true)`);
    return fn(tx);
  });
}
