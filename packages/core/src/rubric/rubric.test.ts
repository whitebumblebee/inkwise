import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activeRuleIds,
  CATEGORIES,
  loadRubric,
  RubricError,
  renderLesson,
} from "./index.ts";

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
      "genre: script\nversion: 1\nrules:\n  no-such-rule: { strictness: normal }\nlimits:\n  words_per_minute: 150\n";
    expect(() =>
      loadRubric(tempRubric(repoRules, { "script.yaml": pack })),
    ).toThrow(/unknown rule id "no-such-rule"/);
  });

  it("accepts a valid genre pack", () => {
    const pack =
      "genre: script\nversion: 1\nrules:\n  say-it-once: { strictness: gentle }\nallow:\n  - repetition for emphasis\nlimits:\n  words_per_minute: 150\n";
    const rubric = loadRubric(tempRubric(repoRules, { "script.yaml": pack }));
    expect(rubric.genres.get("script")?.rules["say-it-once"]?.strictness).toBe(
      "gentle",
    );
  });
});

/** A retired rule appended to the repo rules, so a pack can reference it. */
const retiredRule = `  - id: old-rule
    title: An old rule
    category: reader
    means: Kept only so its id is never reused.
    signs:
      - None.
    explain: Retired.
    lesson: Retired. {quote}
    core: false
    examples:
      - before: a
        after: b
    retired: true
`;
const rulesWithRetired = `${repoRules.trimEnd()}\n${retiredRule}`;
const scriptPack =
  "genre: script\nversion: 1\nrules:\n  say-it-once: { strictness: gentle }\nlimits:\n  words_per_minute: 150\n";

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RubricError);
    return (error as Error).message;
  }
  throw new Error("expected loadRubric to throw");
}

describe("loadRubric error locations (Requirements 9.4, 9.8)", () => {
  it("names the file, the rule index and the field of a missing field", () => {
    const dir = tempRubric(
      repoRules.replace(/\n {4}lesson: Keep the stronger[^\n]*/, ""),
    );
    const message = messageOf(() => loadRubric(dir));
    expect(message).toContain(join(dir, "rules.yaml"));
    expect(message).toMatch(/rules\.2\.lesson: /);
  });

  it("names the rule index and the misspelt field of an unknown key", () => {
    const rules = repoRules.replace(
      "    core: false",
      "    core: false\n    lessson: typo",
    );
    expect(messageOf(() => loadRubric(tempRubric(rules)))).toMatch(
      /rules\.4\.lessson: unknown field/,
    );
  });

  it("rejects a lesson placeholder other than {quote}, with the rule id", () => {
    const rules = repoRules.replace(
      "In {quote}, you're comparing.",
      "In {quote}, you're comparing {thing}.",
    );
    const message = messageOf(() => loadRubric(tempRubric(rules)));
    expect(message).toMatch(
      /rules\.5\.lesson: rule "than-then": unknown placeholder \{thing\}/,
    );
  });

  it("accepts a lesson whose only placeholder is {quote}", () => {
    expect(() => loadRubric(tempRubric(rulesWithRetired))).not.toThrow();
  });
});

describe("genre pack checks (Requirements 10.2, 10.3, 10.4)", () => {
  it("names the genre and the unknown rule id", () => {
    const pack =
      "genre: script\nversion: 1\nrules:\n  no-such-rule: { strictness: normal }\nlimits:\n  words_per_minute: 150\n";
    expect(
      messageOf(() =>
        loadRubric(tempRubric(repoRules, { "script.yaml": pack })),
      ),
    ).toMatch(/script: unknown rule id "no-such-rule"/);
  });

  it("rejects a pack that references a retired rule", () => {
    const pack =
      "genre: blog\nversion: 1\nrules:\n  old-rule: { strictness: normal }\n";
    const dir = tempRubric(rulesWithRetired, { "blog.yaml": pack });
    const message = messageOf(() => loadRubric(dir));
    expect(message).toContain(join(dir, "genres", "blog.yaml"));
    expect(message).toMatch(/blog: rule "old-rule" is retired/);
  });

  it("holds per-platform character limits for social posts", () => {
    const pack =
      "genre: social_post\nversion: 1\nrules: {}\nlimits:\n  max_chars_by_platform: { x: 280, linkedin: 3000, instagram: 2200 }\n";
    const rubric = loadRubric(
      tempRubric(repoRules, { "social_post.yaml": pack }),
    );
    expect(
      rubric.genres.get("social_post")?.limits.max_chars_by_platform,
    ).toEqual({ x: 280, linkedin: 3000, instagram: 2200 });
  });

  it("rejects an unknown platform", () => {
    const pack =
      "genre: social_post\nversion: 1\nrules: {}\nlimits:\n  max_chars_by_platform: { tiktok: 100 }\n";
    expect(
      messageOf(() =>
        loadRubric(tempRubric(repoRules, { "social_post.yaml": pack })),
      ),
    ).toMatch(/limits\.max_chars_by_platform\.tiktok: unknown field/);
  });

  it("allows per-platform limits only on social_post", () => {
    const pack =
      "genre: blog\nversion: 1\nrules: {}\nlimits:\n  max_chars_by_platform: { x: 280 }\n";
    expect(
      messageOf(() => loadRubric(tempRubric(repoRules, { "blog.yaml": pack }))),
    ).toMatch(
      /limits\.max_chars_by_platform: only the social_post pack has per-platform limits/,
    );
  });

  it("requires words_per_minute on the script pack", () => {
    const pack =
      "genre: script\nversion: 1\nrules:\n  say-it-once: { strictness: gentle }\n";
    expect(
      messageOf(() =>
        loadRubric(tempRubric(repoRules, { "script.yaml": pack })),
      ),
    ).toMatch(
      /limits\.words_per_minute: the script pack needs words_per_minute/,
    );
  });

  it("allows words_per_minute only on the script pack", () => {
    const pack =
      "genre: email\nversion: 1\nrules: {}\nlimits:\n  words_per_minute: 150\n";
    expect(
      messageOf(() =>
        loadRubric(tempRubric(repoRules, { "email.yaml": pack })),
      ),
    ).toMatch(
      /limits\.words_per_minute: only the script pack has words_per_minute/,
    );
  });

  it("reads words_per_minute from the script pack", () => {
    const rubric = loadRubric(
      tempRubric(repoRules, { "script.yaml": scriptPack }),
    );
    expect(rubric.genres.get("script")?.limits.words_per_minute).toBe(150);
  });
});

describe("Rubric.hash and packHash (Requirement 10.7)", () => {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");

  it("with no genre files, hashes rules.yaml alone", () => {
    expect(loadRubric(tempRubric(repoRules)).hash).toBe(sha(repoRules));
  });

  it("changes when a pack is added or a pack file changes", () => {
    const none = loadRubric(tempRubric(repoRules));
    const one = loadRubric(
      tempRubric(repoRules, { "script.yaml": scriptPack }),
    );
    const edited = loadRubric(
      tempRubric(repoRules, {
        "script.yaml": scriptPack.replace("150", "160"),
      }),
    );
    expect(new Set([none.hash, one.hash, edited.hash]).size).toBe(3);
    expect(one.packHash.get("script")).toBe(sha(scriptPack));
    expect(edited.packHash.get("script")).not.toBe(one.packHash.get("script"));
  });

  it("is the same for identical files in different directories", () => {
    const files = {
      "script.yaml": scriptPack,
      "blog.yaml": "genre: blog\nversion: 1\nrules: {}\n",
    };
    expect(loadRubric(tempRubric(repoRules, files)).hash).toBe(
      loadRubric(tempRubric(repoRules, files)).hash,
    );
  });
});

describe("activeRuleIds", () => {
  it("lists every rule id except retired ones", () => {
    const rubric = loadRubric(tempRubric(rulesWithRetired));
    const ids = activeRuleIds(rubric);
    expect(ids.has("than-then")).toBe(true);
    expect(ids.has("old-rule")).toBe(false);
    expect(ids.size).toBe(rubric.rules.size - 1);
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
