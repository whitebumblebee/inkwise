import { createHash } from "node:crypto";
import {
  CATEGORIES,
  GENRES,
  GenrePack,
  Rule,
  type Rubric,
} from "@inkwise/core/rubric";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalJson,
  ruleContentHash,
  syncRegistry,
} from "./registry-sync.ts";
import { testPg, type TestPg } from "./testing/pg.ts";

// Feature: 01-foundation, Property 15: Registry sync is idempotent
// **Validates: Requirements 10.6**
//
// For any rubric and any sequence of syncs (the same rubric repeated, edited versions
// interleaved, an earlier version synced again):
// - a second sync straight after a sync inserts nothing and leaves both tables byte-identical;
// - the rows after any sequence are exactly the distinct (rule_id, content_hash) and
//   (genre, content_hash) pairs ever synced, each holding the content it was first synced with;
// - no existing row ever changes.

type SyncInput = Pick<Rubric, "version" | "rules" | "genres" | "packHash">;

/** Short text the schema accepts: non-empty after trim, no NUL (jsonb can't hold \u0000). */
const words = (max: number) =>
  fc
    .array(
      fc.oneof(
        fc.stringMatching(/^[a-z]{1,8}$/),
        fc.string({ unit: "grapheme", minLength: 1, maxLength: 4 }),
      ),
      { minLength: 1, maxLength: max },
    )
    .map((ws) => ws.join(" ").replaceAll("\u0000", "").replace(/[{}]/g, ""))
    .filter((s) => s.trim().length > 0);

const ruleIdArb = fc.stringMatching(/^[a-z][a-z0-9]{0,6}(-[a-z0-9]{1,6}){0,2}$/);

/** A schema-valid, defaulted rule with the given id. */
const ruleVariant = (id: string) =>
  fc
    .record({
      title: words(4).map((s) => s.slice(0, 60)).filter((s) => s.trim().length > 0),
      category: fc.constantFrom(...CATEGORIES),
      means: words(6),
      signs: fc.array(words(4), { minLength: 1, maxLength: 2 }),
      explain: words(6),
      lesson: fc
        .tuple(words(6), fc.boolean())
        .map(([t, q]) => (q ? `${t} {quote}` : t)),
      core: fc.boolean(),
      esl: fc.boolean(),
      examples: fc.array(fc.record({ before: words(3), after: words(3) }), {
        minLength: 1,
        maxLength: 2,
      }),
      retired: fc.boolean(),
    })
    .map((r) => Rule.parse({ id, ...r }));

const packVariant = (genre: (typeof GENRES)[number]) =>
  fc
    .record({
      version: fc.integer({ min: 1, max: 50 }),
      rules: fc.dictionary(
        ruleIdArb,
        fc.record({
          strictness: fc.constantFrom("off", "gentle", "normal", "strict"),
        }),
        { maxKeys: 3 },
      ),
      allow: fc.array(words(3), { maxLength: 2 }),
      wpm: fc.integer({ min: 60, max: 250 }),
    })
    .map(({ wpm, ...p }) =>
      GenrePack.parse({
        genre,
        ...p,
        limits: genre === "script" ? { words_per_minute: wpm } : {},
      }),
    );

/**
 * A small universe of rule and pack variants, a few rubric versions drawn from it (so
 * versions share, edit and drop rules and packs), and a sequence of versions to sync.
 */
const scenario = fc
  .record({
    ruleIds: fc.uniqueArray(ruleIdArb, { minLength: 1, maxLength: 5 }),
    genres: fc.subarray([...GENRES], { minLength: 1, maxLength: 4 }),
  })
  .chain(({ ruleIds, genres }) =>
    fc
      .record({
        ruleVariants: fc.tuple(
          ...ruleIds.map((id) =>
            fc.array(ruleVariant(id), { minLength: 1, maxLength: 3 }),
          ),
        ),
        packVariants: fc.tuple(
          ...genres.map((g) =>
            fc.array(packVariant(g), { minLength: 1, maxLength: 3 }),
          ),
        ),
      })
      .chain(({ ruleVariants, packVariants }) => {
        // A choice of -1 leaves the rule or pack out of that version.
        const version = fc.record({
          version: fc.integer({ min: 1, max: 50 }),
          rules: fc.tuple(
            ...ruleVariants.map((vs) =>
              fc.integer({ min: -1, max: vs.length - 1 }),
            ),
          ),
          packs: fc.tuple(
            ...packVariants.map((vs) =>
              fc.integer({ min: -1, max: vs.length - 1 }),
            ),
          ),
        });
        return fc
          .array(version, { minLength: 1, maxLength: 4 })
          .chain((versions) =>
            fc
              .array(fc.nat({ max: versions.length - 1 }), {
                minLength: 1,
                maxLength: 8,
              })
              .map((sequence) => {
                const rubrics: SyncInput[] = versions.map((v) => {
                  const rules = new Map<string, Rule>();
                  v.rules.forEach((choice, i) => {
                    if (choice >= 0) {
                      const r = ruleVariants[i]![choice]!;
                      rules.set(r.id, r);
                    }
                  });
                  const genresMap = new Map<string, GenrePack>();
                  const packHash = new Map<string, string>();
                  v.packs.forEach((choice, i) => {
                    if (choice >= 0) {
                      const p = packVariants[i]![choice]!;
                      genresMap.set(p.genre, p);
                      // Stands in for the file-bytes hash: one hash per distinct pack content.
                      packHash.set(
                        p.genre,
                        createHash("sha256")
                          .update(canonicalJson(p))
                          .digest("hex"),
                      );
                    }
                  });
                  return {
                    version: v.version,
                    rules,
                    genres: genresMap,
                    packHash,
                  };
                });
                return { rubrics, sequence };
              }),
          );
      }),
  );

interface RuleRow {
  id: string;
  rule_id: string;
  rubric_version: number;
  content_hash: string;
  body: string;
  retired: boolean;
  synced_at: string;
}
interface PackRow {
  id: string;
  genre: string;
  version: number;
  content_hash: string;
  body: string;
  synced_at: string;
}

describe("Property 15: Registry sync is idempotent", () => {
  let pg: TestPg;
  beforeAll(async () => {
    pg = await testPg();
  });
  afterAll(async () => {
    await pg?.close();
  });

  // Every column as text, so equality means byte-identical rows.
  const snapshot = async () => ({
    rules: (
      await pg.query<RuleRow>(
        `select id::text, rule_id, rubric_version, content_hash, body::text as body,
                retired, synced_at::text as synced_at
           from rule order by id`,
      )
    ).rows,
    packs: (
      await pg.query<PackRow>(
        `select id::text, genre::text as genre, version, content_hash,
                body::text as body, synced_at::text as synced_at
           from genre_pack order by id`,
      )
    ).rows,
  });

  it(
    "a repeated sync adds nothing, rows match the distinct versions ever synced, and no row changes",
    async () => {
      await fc.assert(
        fc.asyncProperty(scenario, async ({ rubrics, sequence }) => {
          await pg.exec("truncate rule, genre_pack");

          // The model: the content each (key, hash) pair was first synced with.
          const expectedRules = new Map<
            string,
            { body: Rule; rubricVersion: number; retired: boolean }
          >();
          const expectedPacks = new Map<
            string,
            { body: GenrePack; version: number }
          >();

          for (const index of sequence) {
            const rubric = rubrics[index]!;
            const before = await snapshot();

            let newRules = 0;
            for (const r of rubric.rules.values()) {
              const key = `${r.id}\0${ruleContentHash(r)}`;
              if (!expectedRules.has(key)) {
                newRules++;
                expectedRules.set(key, {
                  body: r,
                  rubricVersion: rubric.version,
                  retired: r.retired,
                });
              }
            }
            let newPacks = 0;
            for (const [genre, p] of rubric.genres) {
              const key = `${genre}\0${rubric.packHash.get(genre)!}`;
              if (!expectedPacks.has(key)) {
                newPacks++;
                expectedPacks.set(key, { body: p, version: p.version });
              }
            }

            expect(await syncRegistry(pg.db, rubric)).toEqual({
              rulesInserted: newRules,
              packsInserted: newPacks,
            });
            const afterFirst = await snapshot();

            // Existing rows never change: every earlier row is still there, byte for byte.
            for (const row of before.rules) expect(afterFirst.rules).toContainEqual(row);
            for (const row of before.packs) expect(afterFirst.packs).toContainEqual(row);

            // Syncing the same rubric again straight away adds nothing and changes nothing.
            expect(await syncRegistry(pg.db, rubric)).toEqual({
              rulesInserted: 0,
              packsInserted: 0,
            });
            expect(await snapshot()).toEqual(afterFirst);

            // The row set is exactly the distinct pairs ever synced, with their first content.
            expect(
              afterFirst.rules.map((r) => `${r.rule_id}\0${r.content_hash}`).sort(),
            ).toEqual([...expectedRules.keys()].sort());
            for (const row of afterFirst.rules) {
              const want = expectedRules.get(`${row.rule_id}\0${row.content_hash}`)!;
              expect(JSON.parse(row.body)).toEqual(want.body);
              expect(row.rubric_version).toBe(want.rubricVersion);
              expect(row.retired).toBe(want.retired);
            }
            expect(
              afterFirst.packs.map((p) => `${p.genre}\0${p.content_hash}`).sort(),
            ).toEqual([...expectedPacks.keys()].sort());
            for (const row of afterFirst.packs) {
              const want = expectedPacks.get(`${row.genre}\0${row.content_hash}`)!;
              expect(JSON.parse(row.body)).toEqual(want.body);
              expect(row.version).toBe(want.version);
            }
          }
        }),
        { numRuns: 100 },
      );
    },
    300_000,
  );
});
