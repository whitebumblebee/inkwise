// Feature: 01-foundation, Property 13: Rubric and genre packs round-trip through YAML
/**
 * **Validates: Requirements 10.8**
 *
 * For all valid rubric and genre-pack values, serialising to YAML (with the library the
 * loader uses) then loading through the real loader produces an equal value. Serialising
 * the loaded value again produces byte-identical files, so the rubric hash and every pack
 * hash are unchanged.
 *
 * Strings include YAML-tricky values: 1.1 booleans (`yes`/`no`/`on`), indicator characters
 * at the start (`-`, `:`, `#`, `?`, `!`, `&`, `*`, `|`, `>`), numbers and dates as strings,
 * multi-line text, quotes, tabs, `{quote}` and arbitrary unicode.
 */
import fc from "fast-check";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { loadRubric, type Rubric } from "./load.ts";
import {
  rubric,
  type RawGenrePack,
  type RawRule,
  type RawRulesFile,
} from "./testing/arbitraries.ts";

const RUNS = { numRuns: 150 };

interface Case {
  rules: RawRulesFile;
  packs: RawGenrePack[];
}

const TRICKY = [
  "yes",
  "no",
  "on",
  "off",
  "y",
  "N",
  "True",
  "false",
  "null",
  "~",
  "-",
  "- looks like a list",
  "-5",
  ": leading colon",
  "key: value",
  "#not a comment",
  "a #b",
  "? question",
  "!tag",
  "&anchor",
  "*alias",
  "%directive",
  "@at",
  "`tick",
  "|",
  "> folded",
  "[1, 2]",
  "'single'",
  '"double"',
  "it's",
  "123",
  "0x1F",
  "0o17",
  "012",
  "1e3",
  "1_000",
  ".inf",
  "-.5",
  ".NaN",
  "2026-11-23",
  "12:30:00",
  "{quote}",
  "say {quote} again",
  "line one\nline two",
  "para one\n\npara two",
  "first\n  indented second",
  "trailing space \nnext",
  "tab\there",
  "back\\slash",
  "línea ü café",
  "中文 हिन्दी",
  "emoji 👩‍💻 🙂",
  "zero\u200Bwidth",
  "nbsp\u00A0inside",
  "crlf\r\nline",
  "--- doc marker",
  "... end marker",
];

/** Valid strings carry no surrounding whitespace: the schema trims (`nonEmpty`). */
const canonical = (max: number) => (s: string) =>
  s.length > 0 && s.length <= max && s === s.trim();

const word = fc.stringMatching(/^[a-z]{1,8}$/);

/** A YAML-tricky, already-canonical string of at most `max` characters. */
const tricky = (max: number) =>
  fc
    .oneof(
      fc.constantFrom(...TRICKY),
      fc
        .array(fc.oneof(word, fc.constantFrom(...TRICKY)), {
          minLength: 2,
          maxLength: 5,
        })
        .chain((parts) =>
          fc.constantFrom(" ", "\n", "").map((sep) => parts.join(sep)),
        ),
      fc.string({ unit: "binary", minLength: 1, maxLength: 40 }),
      fc.string({ unit: "grapheme", minLength: 1, maxLength: 20 }),
    )
    .filter(canonical(max));

/** Lessons may contain `{quote}` but no other `{...}` placeholder (Requirement 9.8). */
const onlyQuotePlaceholders = (s: string) =>
  [...s.matchAll(/\{([^{}]*)\}/g)].every(([, name]) => name === "quote");

const trickyLesson = tricky(300).filter(onlyQuotePlaceholders);

/** Replaces the text fields of a valid rule with tricky strings, keeping it valid. */
const trickyRule = (r: RawRule): fc.Arbitrary<RawRule> =>
  fc
    .record({
      title: tricky(60),
      means: tricky(400),
      signs: fc.array(tricky(200), { minLength: 1, maxLength: 3 }),
      explain: tricky(400),
      lesson: trickyLesson,
      examples: fc.array(
        fc.record({ before: tricky(500), after: tricky(500) }),
        { minLength: 1, maxLength: 2 },
      ),
    })
    .map((text) => ({
      id: r.id,
      title: text.title,
      category: r.category,
      means: text.means,
      signs: text.signs,
      explain: text.explain,
      lesson: text.lesson,
      core: r.core,
      esl: r.esl,
      examples: text.examples,
      retired: r.retired,
    }));

const trickyPack = (p: RawGenrePack): fc.Arbitrary<RawGenrePack> =>
  fc.array(tricky(200), { maxLength: 3 }).map((allow) => ({ ...p, allow }));

/** A valid rubric (shared generator) whose strings are YAML-tricky. */
const trickyRubric: fc.Arbitrary<Case> = rubric.chain((c) =>
  fc
    .record({
      rules: fc.tuple(...c.rules.rules.map(trickyRule)),
      packs: fc.tuple(...c.packs.map(trickyPack)),
    })
    .map(({ rules, packs }) => ({
      rules: { version: c.rules.version, rules },
      packs,
    })),
);

function writeRubric({ rules, packs }: Case): string {
  const dir = mkdtempSync(join(tmpdir(), "rubric-yaml-"));
  writeFileSync(join(dir, "rules.yaml"), stringify(rules));
  mkdirSync(join(dir, "genres"));
  for (const pack of packs) {
    writeFileSync(join(dir, "genres", `${pack.genre}.yaml`), stringify(pack));
  }
  return dir;
}

/** Every file in a rubric directory, keyed by relative path. */
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {
    "rules.yaml": readFileSync(join(dir, "rules.yaml"), "utf8"),
  };
  for (const f of readdirSync(join(dir, "genres")).sort()) {
    out[`genres/${f}`] = readFileSync(join(dir, "genres", f), "utf8");
  }
  return out;
}

/** The loaded rubric as the plain values that are written to YAML. */
function toCase(loaded: Rubric): Case {
  return {
    rules: { version: loaded.version, rules: [...loaded.rules.values()] },
    packs: [...loaded.genres.values()] as RawGenrePack[],
  };
}

function check(c: Case): void {
  const first = writeRubric(c);
  let second: string | undefined;
  try {
    const loaded = loadRubric(first);

    // Parse(serialise(x)) equals x, rule order and pack contents included.
    expect(loaded.version).toBe(c.rules.version);
    expect([...loaded.rules.values()]).toEqual(c.rules.rules);
    expect(Object.fromEntries(loaded.genres)).toEqual(
      Object.fromEntries(c.packs.map((p) => [p.genre, p])),
    );

    // Serialise(loaded) gives the same bytes, so the same hashes and an equal value.
    second = writeRubric(toCase(loaded));
    expect(filesOf(second)).toEqual(filesOf(first));
    const reloaded = loadRubric(second);
    expect(reloaded.hash).toBe(loaded.hash);
    expect(Object.fromEntries(reloaded.packHash)).toEqual(
      Object.fromEntries(loaded.packHash),
    );
    expect(toCase(reloaded)).toEqual(toCase(loaded));
  } finally {
    rmSync(first, { recursive: true, force: true });
    if (second) rmSync(second, { recursive: true, force: true });
  }
}

describe("Property 13: rubric and genre packs round-trip through YAML", () => {
  it("round-trips generated valid rubrics and packs", () => {
    fc.assert(fc.property(rubric, check), RUNS);
  });

  it("round-trips rubrics whose strings are YAML-tricky", () => {
    fc.assert(fc.property(trickyRubric, check), RUNS);
  });

  it.each(TRICKY.filter(canonical(60)))(
    "round-trips %j in every text field",
    (s) => {
      // Every TRICKY value is covered, whatever the random draws above.
      const [base] = fc.sample(rubric, { seed: 13, numRuns: 1 });
      const c = base!;
      const rules = c.rules.rules.map((r) => ({
        ...r,
        title: s,
        means: s,
        signs: [s],
        explain: s,
        lesson: onlyQuotePlaceholders(s) ? s : r.lesson,
        examples: [{ before: s, after: s }],
      }));
      const packs = c.packs.map((p) => ({ ...p, allow: [s] }));
      check({ rules: { ...c.rules, rules }, packs });
    },
  );
});
