import {
  and,
  count,
  eq,
  getTableColumns,
  isNotNull,
  type SQL,
} from "drizzle-orm";
import {
  getTableConfig,
  type PgColumn,
  type PgTable,
} from "drizzle-orm/pg-core";
import { account, user, userKey, usageEvent } from "../schema/index.ts";
import { userDataTables } from "../schema/registry.ts";
import { RepoWriteError, writeFailed } from "./errors.ts";
import { isUuid } from "./cursor.ts";
import type { Db, ScopeContext } from "./scope.ts";

// Account deletion (design §5, Requirement 4). Runs inside the caller's `forUser`
// transaction, so any failure rolls every statement back (Requirement 4.8).

export interface AccountSummary {
  email: string;
  /**
   * Linked sign-in methods: each `account.provider` (e.g. "google"), plus "email" when the
   * email address is verified (magic link). Sorted, no duplicates.
   */
  signInMethods: string[];
  /**
   * Rows the user owns per User_Data_Table, keyed by table name, in the order
   * `deleteEverything` deletes them. `usage_event` is not here: it is unlinked, not deleted.
   */
  counts: Record<string, number>;
  /** The user's usage_event rows, which deletion keeps with user_id set to null. */
  usageEvents: number;
}

export interface DeletionResult {
  /** Rows deleted per table, keyed by table name, in statement order (user_key first, user last). */
  deleted: Record<string, number>;
  /** usage_event rows whose user_id was set to null (Requirement 4.5). */
  usageEventsUnlinked: number;
}

export interface AccountRepo {
  /** What the account and delete screens show: email, sign-in methods and row counts. */
  summary(): Promise<AccountSummary>;
  /**
   * Deletes the signed-in user's account in this transaction (Requirement 4.4): `user_key`
   * first (crypto-shred), then unlinks `usage_event`, then every other User_Data_Table
   * leaves first, then `user`. Returns the per-table counts.
   */
  deleteEverything(): Promise<DeletionResult>;
}

const USER = getTableConfig(user).name;
const USER_KEY = getTableConfig(userKey).name;
const USAGE_EVENT = getTableConfig(usageEvent).name;

function userIdColumn(table: PgTable): PgColumn {
  const col = Object.values(getTableColumns(table)).find(
    (c) => c.name === "user_id",
  );
  if (!col)
    throw new Error(`${getTableConfig(table).name} has no user_id column`);
  return col;
}

/**
 * Every User_Data_Table except user_key, usage_event and user, children before parents.
 * Derived from the schema, so a new table is deleted without a change here.
 */
export function deletionOrder(): PgTable[] {
  const special = new Set([USER, USER_KEY, USAGE_EVENT]);
  return userDataTables()
    .filter((t) => !special.has(getTableConfig(t).name))
    .reverse();
}

/** Rows affected by a write without RETURNING: PGlite reports `affectedRows`, node-postgres `rowCount`. */
function affected(result: unknown): number {
  const r = result as { affectedRows?: unknown; rowCount?: unknown };
  const n = typeof r.affectedRows === "number" ? r.affectedRows : r.rowCount;
  if (typeof n !== "number")
    throw new Error("driver returned no affected-row count");
  return n;
}

/**
 * The entry point for account deletion: runs `account.deleteEverything()` in one `forUser`
 * transaction. Failures outside the repository method (the scope's `set_config`, or COMMIT
 * itself) surface as the same text-free RepoWriteError as a failed statement, keeping only
 * the SQLSTATE (Requirement 4.8; found by Property 5).
 */
export async function deleteAccount(
  db: Db,
  userId: string,
): Promise<DeletionResult> {
  if (!isUuid(userId)) throw new Error("userId must be a UUID");
  try {
    return await db.forUser(userId, (repo) => repo.account.deleteEverything());
  } catch (e) {
    if (e instanceof RepoWriteError) throw e;
    throw writeFailed("account.deleteEverything", e);
  }
}

export function accountRepo({ tx, userId }: ScopeContext): AccountRepo {
  const countOwn = async (table: PgTable, ...extra: SQL[]) => {
    const [row] = await tx
      .select({ n: count() })
      .from(table)
      .where(and(eq(userIdColumn(table), userId), ...extra));
    return row?.n ?? 0;
  };
  return {
    async summary() {
      const [me] = await tx
        .select({ email: user.email, emailVerified: user.emailVerified })
        .from(user)
        .where(and(eq(user.id, userId), eq(user.userId, userId)));
      if (!me)
        throw new RepoWriteError("account.summary", undefined, "no user");
      const providers = await tx
        .select({ provider: account.provider })
        .from(account)
        .where(eq(account.userId, userId));
      const methods = new Set(providers.map((p) => p.provider));
      if (me.emailVerified) methods.add("email");
      const counts: Record<string, number> = {
        [USER_KEY]: await countOwn(userKey),
      };
      for (const t of deletionOrder())
        counts[getTableConfig(t).name] = await countOwn(t);
      counts[USER] = await countOwn(user);
      return {
        email: me.email,
        signInMethods: [...methods].sort(),
        counts,
        usageEvents: await countOwn(usageEvent, isNotNull(usageEvent.userId)),
      };
    },
    async deleteEverything() {
      const deleted: Record<string, number> = {};
      try {
        // 1. Crypto-shred: without the wrapped data key, no ciphertext can be read again.
        deleted[USER_KEY] = affected(
          await tx.delete(userKey).where(eq(userKey.userId, userId)),
        );
        // 2. Keep the cost history, unlinked (Requirement 4.5). Postgres checks an UPDATE's
        //    new row against the SELECT policies whenever the statement reads a column (a
        //    WHERE, a SET expression, RETURNING), and usage_event_own_select never matches a
        //    null user_id. So this one statement has no WHERE: RLS's usage_event_own_unlink
        //    (USING user_id = me) picks the rows. The count guard is the second layer: if RLS
        //    were ever bypassed, the update would touch other users' rows, the counts would
        //    differ, and the throw rolls the whole transaction back. (Product-owner decision,
        //    task 14.3.)
        const usageEventsUnlinked = await countOwn(
          usageEvent,
          isNotNull(usageEvent.userId),
        );
        const unlinked = affected(
          await tx.update(usageEvent).set({ userId: null }),
        );
        if (unlinked !== usageEventsUnlinked)
          throw new RepoWriteError(
            "account.deleteEverything",
            undefined,
            "usage_event unlink count mismatch",
          );
        // 3. Every other User_Data_Table, leaves first.
        for (const t of deletionOrder())
          deleted[getTableConfig(t).name] = affected(
            await tx.delete(t).where(eq(userIdColumn(t), userId)),
          );
        // 4. The user row itself.
        deleted[USER] = affected(
          await tx
            .delete(user)
            .where(and(eq(user.id, userId), eq(user.userId, userId))),
        );
        return { deleted, usageEventsUnlinked };
      } catch (e) {
        if (e instanceof RepoWriteError) throw e;
        throw writeFailed("account.deleteEverything", e);
      }
    },
  };
}
