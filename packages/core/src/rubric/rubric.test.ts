import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CATEGORIES, loadRubric, RubricError, renderLesson } from "./index.ts";

const repoRubric = resolve(import.meta.dirname, "../../../../rubric");

function tempRubric(
  rules: string,
  genres: Record<string, string> = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), "rubric-"));
  writeFileSync(join(dir, "rules.yaml"), rules);
  if (Object.keys(genres).length > 0) {
    mkdirSync(join(dir, "genres"));
    for (const [name, body] of Object.entries(genres))
      writeFileSync(join(dir, "genres", name), body);
  }
  return dir;
}

const repoRules = readFileSync(join(repoRubric, "rules.yaml"), "utf8");

describe("rubric/rules.yaml in the repo", () => {
  const rubric = loadRubric(repoRubric);

  it("has at least one active rule in every category", () => {
    for (const category of CATEGORIES) {
      const active = [...rubric.rules.values()].filter(
        (r) => r.category === category && !r.retired,
      );
      expect(active.length, `category ${category}`).toBeGreaterThan(0);
    }
  });

  it("every lesson quotes the writer's words with {quote}", () => {
    for (const rule of rubric.rules.values()) {
      expect(rule.lesson, rule.id).toContain("{quote}");
    }
  });

  it("includes rules for mistakes common among writers whose first language isn't English", () => {
    expect(
      [...rubric.rules.values()].some(
        (r) => r.esl && r.category === "correctness",
      ),
    ).toBe(true);
  });

  it("hashes the raw file so a change produces a new prompt version", () => {
    expect(rubric.hash).toMatch(/^[0-9a-f]{64}$/);
    const changed = loadRubric(
      tempRubric(repoRules.replace("Say the one thing", "Say one thing")),
    );
    expect(changed.hash).not.toBe(rubric.hash);
  });
});

describe("loadRubric rejects malformed files", () => {
  it("rejects a duplicate rule id", () => {
    const rules = repoRules.replace("id: say-it-once", "id: name-the-thing");
    expect(() => loadRubric(tempRubric(rules))).toThrow(
      /duplicate rule id "name-the-thing"/,
    );
  });

  it("rejects an unknown category", () => {
    const rules = repoRules.replace("category: reader", "category: vibes");
    expect(() => loadRubric(tempRubric(rules))).toThrow(RubricError);
  });

  it("rejects a missing lesson", () => {
    const rules = repoRules.replace(
      /\n {4}lesson: Keep the stronger[^\n]*/,
      "",
    );
    expect(() => loadRubric(tempRubric(rules))).toThrow(/lesson/);
  });

  it("rejects a non-kebab-case id", () => {
    const rules = repoRules.replace("id: than-then", "id: Than_Then");
    expect(() => loadRubric(tempRubric(rules))).toThrow(/kebab-case/);
  });

  it("rejects an unknown field, so typos don't pass silently", () => {
    const rules = repoRules.replace(
      "    core: false",
      "    core: false\n    lessson: typo",
    );
    expect(() => loadRubric(tempRubric(rules))).toThrow(RubricError);
  });

  it("rejects a genre pack that references a rule that doesn't exist", () => {
    const pack =
      "genre: script\nversion: 1\nrules:\n  no-such-rule: { strictness: normal }\n";
    expect(() =>
      loadRubric(tempRubric(repoRules, { "script.yaml": pack })),
    ).toThrow(/unknown rule id "no-such-rule"/);
  });

  it("accepts a valid genre pack", () => {
    const pack =
      "genre: script\nversion: 1\nrules:\n  say-it-once: { strictness: gentle }\nallow:\n  - repetition for emphasis\n";
    const rubric = loadRubric(tempRubric(repoRules, { "script.yaml": pack }));
    expect(rubric.genres.get("script")?.rules["say-it-once"]?.strictness).toBe(
      "gentle",
    );
  });
});

describe("renderLesson", () => {
  it("inserts the writer's own words", () => {
    const rule = loadRubric(repoRubric).rules.get("name-the-thing");
    expect(rule).toBeDefined();
    expect(renderLesson(rule!, "really very good")).toContain(
      '"really very good" is a verdict',
    );
  });
});
