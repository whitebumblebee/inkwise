import { eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { KeyWrapper } from "@inkwise/core/crypto";
import {
  book,
  document,
  revision,
  usageEvent,
  user,
  userKey,
  workspace,
} from "../schema/index.ts";
import { buildHeavyUser, HEAVY, type HeavySeed } from "./heavy.ts";

type Db = PgDatabase<PgQueryResultHKT>;

async function insertChunked<T>(
  rows: T[],
  insert: (chunk: T[]) => Promise<unknown>,
  size = 500,
) {
  for (let i = 0; i < rows.length; i += size)
    await insert(rows.slice(i, i + size));
}

/** Replaces the heavy user (and only that user) with a fresh copy. Returns row counts. */
export async function seedHeavy(
  db: Db,
  wrapper: KeyWrapper,
  spec: HeavySeed = HEAVY,
) {
  const rows = await buildHeavyUser(wrapper, spec);
  await db.transaction(async (tx) => {
    // Seeded account only. usage_event rows are unlinked (not deleted) when a real account
    // is deleted, so the seed removes its own usage rows explicitly before re-creating them.
    const old = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, spec.email));
    for (const { id } of old)
      await tx.delete(usageEvent).where(eq(usageEvent.userId, id));
    await tx.delete(user).where(eq(user.email, spec.email));
    await tx.insert(user).values(rows.user);
    await tx.insert(workspace).values(rows.workspace);
    await tx.insert(userKey).values(rows.userKey);
    await tx.insert(book).values(rows.book);
    await insertChunked(rows.document, (c) => tx.insert(document).values(c));
    await insertChunked(rows.revision, (c) => tx.insert(revision).values(c));
    await insertChunked(rows.usageEvent, (c) =>
      tx.insert(usageEvent).values(c),
    );
  });
  return {
    documents: rows.document.length,
    bookWords: rows.document
      .filter((d) => d.bookId)
      .reduce((s, d) => s + (d.wordCount ?? 0), 0),
    revisions: rows.revision.length,
    usageEvents: rows.usageEvent.length,
  };
}
