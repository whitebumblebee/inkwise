/**
 * Test-only fast-check generators for valid rubric files and genre packs, as plain values
 * (the shape that is written to YAML). Shared by the rubric property tests (Property 12
 * loader error locations; Property 13 YAML round trip can reuse them).
 */
import fc from "fast-check";
import { CATEGORIES, GENRES, type Category, type Genre } from "../schema.ts";

export interface RawRule {
  id: string;
  title: string;
  category: Category;
  means: string;
  signs: string[];
  explain: string;
  lesson: string;
  core: boolean;
  esl: boolean;
  examples: { before: string; after: string }[];
  retired: boolean;
}

export interface RawRulesFile {
  version: number;
  rules: RawRule[];
}

export interface RawGenrePack {
  genre: Genre;
  version: number;
  rules: Record<string, { strictness: "off" | "gentle" | "normal" | "strict" }>;
  allow: string[];
  limits: {
    max_chars?: number;
    max_chars_by_platform?: {
      x?: number;
      linkedin?: number;
      instagram?: number;
    };
    words_per_minute?: number;
  };
}

/** Every field a rule may carry, and the ones the schema requires. */
export const RULE_FIELDS = [
  "id",
  "title",
  "category",
  "means",
  "signs",
  "explain",
  "lesson",
  "core",
  "esl",
  "examples",
  "retired",
] as const;
export const REQUIRED_RULE_FIELDS = [
  "id",
  "title",
  "category",
  "means",
  "signs",
  "explain",
  "lesson",
  "core",
  "examples",
] as const;

const word = fc.stringMatching(/^[a-z]{1,8}$/);
/** Space-joined words, never longer than about 9 * maxWords characters. */
export const text = (maxWords: number) =>
  fc
    .array(word, { minLength: 1, maxLength: maxWords })
    .map((ws) => ws.join(" "));

export const ruleId = fc.stringMatching(
  /^[a-z][a-z0-9]{0,6}(-[a-z0-9]{1,6}){0,2}$/,
);

const lesson = fc
  .tuple(text(20), fc.boolean())
  .map(([t, quoted]) => (quoted ? `${t} {quote}` : t));

/** A valid rule with the given id and category. */
export const rule = (id: string, category: Category, retired = false) =>
  fc.record({
    id: fc.constant(id),
    title: text(5),
    category: fc.constant(category),
    means: text(20),
    signs: fc.array(text(10), { minLength: 1, maxLength: 3 }),
    explain: text(20),
    lesson,
    core: fc.boolean(),
    esl: fc.boolean(),
    examples: fc.array(fc.record({ before: text(8), after: text(8) }), {
      minLength: 1,
      maxLength: 2,
    }),
    retired: fc.constant(retired),
  });

/**
 * A valid rules file: unique ids, every category has an active rule, some extra rules
 * (possibly retired) in any category, in shuffled order.
 */
export const rulesFile: fc.Arbitrary<RawRulesFile> = fc
  .uniqueArray(ruleId, {
    minLength: CATEGORIES.length,
    maxLength: CATEGORIES.length + 8,
  })
  .chain((ids) => {
    const extras = ids.slice(CATEGORIES.length);
    const anchors = CATEGORIES.map((c, i) => rule(ids[i]!, c));
    const others = extras.map((id) =>
      fc
        .tuple(fc.constantFrom(...CATEGORIES), fc.boolean())
        .chain(([c, retired]) => rule(id, c, retired)),
    );
    return fc.tuple(
      fc.integer({ min: 1, max: 50 }),
      fc.tuple(...anchors, ...others),
    );
  })
  .chain(([version, rules]) =>
    fc
      .shuffledSubarray(rules, {
        minLength: rules.length,
        maxLength: rules.length,
      })
      .map((shuffled) => ({ version, rules: shuffled })),
  );

const positive = fc.integer({ min: 1, max: 100_000 });

/** A valid pack for `genre` that references only `activeIds`. */
export const genrePack = (genre: Genre, activeIds: readonly string[]) =>
  fc
    .record({
      version: fc.integer({ min: 1, max: 50 }),
      ids: fc.subarray([...activeIds]),
      strictness: fc.constantFrom<RawGenrePack["rules"][string]["strictness"]>(
        "off",
        "gentle",
        "normal",
        "strict",
      ),
      allow: fc.array(text(6), { maxLength: 3 }),
      maxChars: fc.option(positive, { nil: undefined }),
      platform: fc.option(
        fc.record(
          { x: positive, linkedin: positive, instagram: positive },
          { requiredKeys: [] },
        ),
        { nil: undefined },
      ),
      wpm: fc.integer({ min: 60, max: 250 }),
    })
    .map(
      ({
        version,
        ids,
        strictness,
        allow,
        maxChars,
        platform,
        wpm,
      }): RawGenrePack => {
        const limits: RawGenrePack["limits"] = {};
        if (maxChars !== undefined) limits.max_chars = maxChars;
        if (genre === "social_post" && platform !== undefined)
          limits.max_chars_by_platform = platform;
        if (genre === "script") limits.words_per_minute = wpm;
        return {
          genre,
          version,
          rules: Object.fromEntries(ids.map((id) => [id, { strictness }])),
          allow,
          limits,
        };
      },
    );

/** A valid rules file together with valid packs for a non-empty subset of genres. */
export const rubric: fc.Arbitrary<{
  rules: RawRulesFile;
  packs: RawGenrePack[];
}> = rulesFile.chain((rules) => {
  const active = rules.rules.filter((r) => !r.retired).map((r) => r.id);
  return fc
    .subarray([...GENRES], { minLength: 1 })
    .chain((genres) => fc.tuple(...genres.map((g) => genrePack(g, active))))
    .map((packs) => ({ rules, packs }));
});
