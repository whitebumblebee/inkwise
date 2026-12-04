import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { uuidv7 } from "@inkwise/core/ids";
import type { Genre, Rubric, Rule } from "@inkwise/core/rubric";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { Database } from "./repo/scope.ts";
import * as schema from "./schema/index.ts";
import { genrePack, rule } from "./schema/index.ts";

/**
 * Registry_Sync (Requirements 10.5, 10.6; design §6): copies the rubric's rules and genre
 * packs into the Global_Registry tables `rule` and `genre_pack`. Insert-only: a row is keyed
 * by `(rule_id, content_hash)` / `(genre, content_hash)` and conflicts do nothing, so a
 * changed rule or pack adds a new row, earlier versions stay, and a re-run on unchanged
 * files inserts nothing. Runs as the owner role (`DATABASE_URL_MIGRATE`); `inkwise_app` has
 * SELECT only on both tables (migration 0004), so it is refused.
 *
 * Content hashes:
 * - rule: sha256 (hex) of `canonicalJson(rule)`, the parsed and defaulted Rule value with
 *   object keys sorted at every level and array order kept. Formatting, comments and key
 *   order in rules.yaml don't change it; any field change (including `retired`) does.
 * - pack: `rubric.packHash`, the sha256 of the genre file's bytes (from the loader).
 */

/** The default rubric folder in a checkout: `<repo>/rubric`. `RUBRIC_DIR` overrides it. */
export const DEFAULT_RUBRIC_DIR = resolve(
  import.meta.dirname,
  "../../../rubric",
);

/** Drizzle on the owner pool (`DATABASE_URL_MIGRATE`), for migrate.ts and the CLI. */
export function ownerDatabase(pool: pg.Pool): NodePgDatabase<typeof schema> {
  return drizzle(pool, { schema });
}

/** JSON with object keys sorted at every level; `undefined` members are dropped, as in JSON. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
}

export function ruleContentHash(value: Rule): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export interface RegistrySyncResult {
  rulesInserted: number;
  packsInserted: number;
}

/** Writes every rule and pack version in one transaction. Returns how many rows were new. */
export async function syncRegistry(
  db: Database,
  rubric: Pick<Rubric, "version" | "rules" | "genres" | "packHash">,
): Promise<RegistrySyncResult> {
  const ruleRows = [...rubric.rules.values()].map((r) => ({
    id: uuidv7(),
    ruleId: r.id,
    rubricVersion: rubric.version,
    contentHash: ruleContentHash(r),
    body: r,
    retired: r.retired,
  }));
  const packRows = [...rubric.genres.entries()].map(([genre, pack]) => {
    const contentHash = rubric.packHash.get(genre);
    if (!contentHash) throw new Error(`no packHash for genre "${genre}"`);
    return {
      id: uuidv7(),
      genre: genre as Genre,
      version: pack.version,
      contentHash,
      body: pack,
    };
  });
  return db.transaction(async (tx) => {
    const rules = ruleRows.length
      ? await tx
          .insert(rule)
          .values(ruleRows)
          .onConflictDoNothing({ target: [rule.ruleId, rule.contentHash] })
          .returning({ id: rule.id })
      : [];
    const packs = packRows.length
      ? await tx
          .insert(genrePack)
          .values(packRows)
          .onConflictDoNothing({
            target: [genrePack.genre, genrePack.contentHash],
          })
          .returning({ id: genrePack.id })
      : [];
    return { rulesInserted: rules.length, packsInserted: packs.length };
  });
}

/**
 * What the migrate job runs: `applyMigrations`, then Registry_Sync. If the migrations fail
 * the sync does not run and the migration error propagates (the deploy stops).
 */
export async function migrateThenSync(
  db: Database,
  rubric: Pick<Rubric, "version" | "rules" | "genres" | "packHash">,
  applyMigrations: () => Promise<void>,
): Promise<RegistrySyncResult> {
  await applyMigrations();
  return syncRegistry(db, rubric);
}
