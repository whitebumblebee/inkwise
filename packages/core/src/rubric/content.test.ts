import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { activeRuleIds, CATEGORIES, GENRES, loadRubric } from "./index.ts";

// Checks the real rubric/ content (Requirements 9.1–9.3, 10.1, 10.4). Schema and loader
// errors are covered in rubric.test.ts; this file pins what the product promises.
const repoRubric = resolve(import.meta.dirname, "../../../../rubric");
const rubric = loadRubric(repoRubric);
const active = [...rubric.rules.values()].filter((r) => !r.retired);

/**
 * The ESL topics of Requirement 9.3 and the rules that cover each. The schema has no topic
 * field, so this mapping is reviewed by hand; the test checks every rule named here exists,
 * is active, is `esl: true` and is a correctness rule.
 */
const ESL_TOPICS: Record<string, readonly string[]> = {
  articles: ["article-before-singular", "no-the-for-general"],
  prepositions: ["verb-without-preposition", "since-or-for", "fixed-preposition"],
  "tense agreement": ["keep-the-tense", "finished-time-simple-past", "state-verbs"],
  "subject-verb agreement": ["subject-verb-agreement", "each-and-one-of"],
  "countable and uncountable nouns": ["uncountable-noun", "fewer-or-less"],
  "question word order": ["question-word-order", "question-inside-sentence"],
};

describe("rubric/rules.yaml content", () => {
  it("holds at least 30 active rules", () => {
    expect(active.length).toBeGreaterThanOrEqual(30);
  });

  it("holds at least 2 active rules in each of the six categories (9.2)", () => {
    for (const category of CATEGORIES) {
      const n = active.filter((r) => r.category === category).length;
      expect(n, `category ${category}`).toBeGreaterThanOrEqual(2);
    }
  });

  it("gives every rule the fields of 9.1, a {quote} lesson and an example", () => {
    for (const rule of active) {
      expect(rule.title.trim(), rule.id).not.toBe("");
      expect(rule.means.trim(), rule.id).not.toBe("");
      expect(rule.explain.trim(), rule.id).not.toBe("");
      expect(rule.signs.length, rule.id).toBeGreaterThan(0);
      expect(typeof rule.core, rule.id).toBe("boolean");
      expect(typeof rule.esl, rule.id).toBe("boolean");
      expect(rule.lesson, rule.id).toContain("{quote}");
      expect(rule.examples.length, rule.id).toBeGreaterThan(0);
      for (const ex of rule.examples) {
        expect(ex.after, rule.id).not.toBe(ex.before);
      }
    }
  });

  it("keeps the six Session 0 rule ids", () => {
    for (const id of [
      "one-real-idea",
      "name-the-thing",
      "say-it-once",
      "write-for-the-reader",
      "one-idea-per-sentence",
      "than-then",
    ]) {
      expect(rubric.rules.get(id)?.retired, id).toBe(false);
    }
  });

  it("holds at least 12 active esl rules (9.3)", () => {
    expect(active.filter((r) => r.esl).length).toBeGreaterThanOrEqual(12);
  });

  it.each(Object.entries(ESL_TOPICS))(
    "covers the ESL topic %s with an active esl correctness rule",
    (_topic, ids) => {
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        const rule = rubric.rules.get(id);
        expect(rule, id).toBeDefined();
        expect(rule!.retired, id).toBe(false);
        expect(rule!.esl, id).toBe(true);
        expect(rule!.category, id).toBe("correctness");
      }
    },
  );

  it("has core rules in every category, so graduation has something to count", () => {
    for (const category of CATEGORIES) {
      expect(
        active.some((r) => r.category === category && r.core),
        `category ${category}`,
      ).toBe(true);
    }
  });
});

describe("rubric/genres content (10.1, 10.4)", () => {
  it("has exactly one pack file per genre", () => {
    const files = readdirSync(join(repoRubric, "genres"))
      .filter((f) => f.endsWith(".yaml"))
      .sort();
    expect(files).toEqual(GENRES.map((g) => `${g}.yaml`).sort());
    expect([...rubric.genres.keys()].sort()).toEqual([...GENRES].sort());
  });

  it("references only rule ids that exist and are active", () => {
    const ids = activeRuleIds(rubric);
    for (const [genre, pack] of rubric.genres) {
      for (const id of Object.keys(pack.rules)) {
        expect(ids.has(id), `${genre}: ${id}`).toBe(true);
      }
    }
  });

  it("says how strictly every active rule applies in every pack", () => {
    const ids = [...activeRuleIds(rubric)].sort();
    for (const [genre, pack] of rubric.genres) {
      expect(Object.keys(pack.rules).sort(), genre).toEqual(ids);
    }
  });

  it("says what each genre allows", () => {
    for (const [genre, pack] of rubric.genres) {
      expect(pack.allow.length, genre).toBeGreaterThan(0);
    }
  });

  it("holds the social_post limits for X, LinkedIn and Instagram", () => {
    expect(
      rubric.genres.get("social_post")?.limits.max_chars_by_platform,
    ).toEqual({ x: 280, linkedin: 3000, instagram: 2200 });
  });

  it("holds a words-per-minute rate in the script pack", () => {
    const wpm = rubric.genres.get("script")?.limits.words_per_minute;
    expect(wpm).toBeGreaterThanOrEqual(100);
    expect(wpm).toBeLessThanOrEqual(200);
  });

  it("allows fragments where the genre does", () => {
    for (const genre of ["script", "social_post", "novel_chapter", "short_story"]) {
      expect(
        rubric.genres.get(genre)?.allow.some((a) => /fragment/i.test(a)),
        genre,
      ).toBe(true);
    }
  });
});
