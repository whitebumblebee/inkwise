import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { KeyWrapper } from "@inkwise/core/crypto";
import { loadRubric } from "@inkwise/core/rubric";
import {
  book,
  document,
  revision,
  skillState,
  suggestion,
  usageEvent,
  user,
  userKey,
  workspace,
  writerProfile,
} from "../schema/index.ts";
import {
  buildHeavyUser,
  HEAVY,
  type HeavySeed,
  type SeedRows,
  type SeedRule,
} from "./heavy.ts";

type Db = PgDatabase<PgQueryResultHKT>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The repo's rubric/ when run from source (pnpm seed, tests). */
// Resolved on call, not at import: bundlers (Next's Turbopack) leave `import.meta.dirname`
// undefined, and `@inkwise/db` is imported by the web app's composition root.
const defaultRubricDir = (): string =>
  resolve(import.meta.dirname, "../../../../rubric");

/**
 * The active (not retired) rules of the current rubric, in file order. Read from the rubric
 * rather than hard-coded so renamed or added rules are picked up. `RUBRIC_DIR` overrides
 * the location (the bundled seed job has no repo layout).
 */
export function seedRules(rubricDir: string = defaultRubricDir()): SeedRule[] {
  return [...loadRubric(rubricDir).rules.values()]
    .filter((r) => !r.retired)
    .map((r) => ({ id: r.id, category: r.category }));
}

async function insertChunked<T>(
  rows: T[],
  insert: (chunk: T[]) => Promise<unknown>,
  size = 500,
) {
  for (let i = 0; i < rows.length; i += size)
    await insert(rows.slice(i, i + size));
}

/** Inserts one seeded user's rows, parents before children. */
export async function insertSeedRows(tx: Tx, rows: SeedRows): Promise<void> {
  await tx.insert(user).values(rows.user);
  await tx.insert(workspace).values(rows.workspace);
  await tx.insert(userKey).values(rows.userKey);
  await tx.insert(book).values(rows.book);
  await insertChunked(rows.document, (c) => tx.insert(document).values(c));
  await insertChunked(rows.revision, (c) => tx.insert(revision).values(c), 100);
  await insertChunked(rows.usageEvent, (c) => tx.insert(usageEvent).values(c));
  await insertChunked(rows.suggestion, (c) => tx.insert(suggestion).values(c));
  if (rows.writerProfile.length)
    await tx.insert(writerProfile).values(rows.writerProfile);
  if (rows.skillState.length)
    await tx.insert(skillState).values(rows.skillState);
}

/** Replaces the heavy user (and only that user) with a fresh copy. Returns row counts. */
export async function seedHeavy(
  db: Db,
  wrapper: KeyWrapper,
  spec: HeavySeed = HEAVY,
  rules: readonly SeedRule[] = seedRules(),
) {
  const rows = await buildHeavyUser(wrapper, spec, Date.now(), rules);
  await db.transaction(async (tx) => {
    // Seeded account only, found by its email. usage_event rows are unlinked (not deleted)
    // when a real account is deleted, so the seed removes its own usage rows explicitly.
    // The content tables cascade from user, but are deleted by user_id explicitly so the
    // reset never depends on a foreign key's delete rule.
    const old = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, spec.email));
    for (const { id } of old) {
      await tx.delete(usageEvent).where(eq(usageEvent.userId, id));
      await tx.delete(suggestion).where(eq(suggestion.userId, id));
      await tx.delete(skillState).where(eq(skillState.userId, id));
      await tx.delete(writerProfile).where(eq(writerProfile.userId, id));
      await tx.delete(user).where(eq(user.id, id));
    }
    await insertSeedRows(tx, rows);
  });
  return {
    documents: rows.document.length,
    bookWords: rows.document
      .filter((d) => d.bookId)
      .reduce((s, d) => s + (d.wordCount ?? 0), 0),
    revisions: rows.revision.length,
    usageEvents: rows.usageEvent.length,
    suggestions: rows.suggestion.length,
    profileVersions: rows.writerProfile.length,
    skillStates: rows.skillState.length,
  };
}
