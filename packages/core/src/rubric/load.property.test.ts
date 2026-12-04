// Feature: 01-foundation, Property 12: The rubric loader reports the precise location of an error
/**
 * **Validates: Requirements 9.4, 9.5, 9.6, 9.8**
 *
 * For all valid rubrics with exactly one injected fault, loadRubric fails with a RubricError
 * that names the faulty file and exactly one issue at the fault's location. Valid rubrics
 * load without error.
 */
import fc from "fast-check";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { loadRubric, RubricError } from "./load.ts";
import { CATEGORIES, GENRES, type Genre } from "./schema.ts";
import {
  genrePack,
  REQUIRED_RULE_FIELDS,
  RULE_FIELDS,
  rubric,
  rule,
  ruleId,
  type RawGenrePack,
  type RawRulesFile,
} from "./testing/arbitraries.ts";

const RUNS = { numRuns: 150 };

interface Case {
  rules: RawRulesFile;
  packs: RawGenrePack[];
}

/** Where the fault is: the file ("rules" or a pack's genre) and the one issue line. */
interface Expected {
  file: "rules" | Genre;
  /** The issue line must start with this (field faults) or equal it (`exact`). */
  issue: string;
  exact: boolean;
}

interface Faulted {
  case: Case;
  expected: Expected;
  fault: string;
}

function writeRubric({ rules, packs }: Case): string {
  const dir = mkdtempSync(join(tmpdir(), "rubric-prop-"));
  writeFileSync(join(dir, "rules.yaml"), stringify(rules));
  mkdirSync(join(dir, "genres"));
  for (const pack of packs) {
    writeFileSync(join(dir, "genres", `${pack.genre}.yaml`), stringify(pack));
  }
  return dir;
}

function withRubric<T>(c: Case, fn: (dir: string) => T): T {
  const dir = writeRubric(c);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const clone = (c: Case): Case => structuredClone(c);
const index = (n: number) => fc.integer({ min: 0, max: n - 1 });

/** A required field removed from one rule. */
const missingField = (c: Case) =>
  fc
    .tuple(
      index(c.rules.rules.length),
      fc.constantFrom(...REQUIRED_RULE_FIELDS),
    )
    .map(([i, field]): Faulted => {
      const next = clone(c);
      delete (
        next.rules.rules[i] as unknown as Partial<Record<string, unknown>>
      )[field];
      return {
        case: next,
        fault: `missing rules.${i}.${field}`,
        expected: {
          file: "rules",
          issue: `rules.${i}.${field}: `,
          exact: false,
        },
      };
    });

/** One field of one rule given a value of the wrong type. */
const wrongType = (c: Case) =>
  fc
    .tuple(index(c.rules.rules.length), fc.constantFrom(...RULE_FIELDS))
    .map(([i, field]): Faulted => {
      const next = clone(c);
      const r = next.rules.rules[i] as unknown as Record<string, unknown>;
      const current = r[field];
      // Strings become numbers; booleans, arrays and everything else become a string.
      r[field] = typeof current === "string" ? 42 : "not the right type";
      return {
        case: next,
        fault: `wrong type rules.${i}.${field}`,
        expected: {
          file: "rules",
          issue: `rules.${i}.${field}: `,
          exact: false,
        },
      };
    });

/** A field the schema doesn't know, e.g. a typo such as `lessson`. */
const unknownField = (c: Case) =>
  fc
    .tuple(
      index(c.rules.rules.length),
      fc
        .stringMatching(/^[a-z][a-z_]{0,11}$/)
        .filter((k) => !(RULE_FIELDS as readonly string[]).includes(k)),
    )
    .map(([i, key]): Faulted => {
      const next = clone(c);
      (next.rules.rules[i] as unknown as Record<string, unknown>)[key] =
        "extra";
      return {
        case: next,
        fault: `unknown field rules.${i}.${key}`,
        expected: {
          file: "rules",
          issue: `rules.${i}.${key}: unknown field`,
          exact: true,
        },
      };
    });

/** A lesson placeholder other than {quote} (Requirement 9.8). */
const badPlaceholder = (c: Case) =>
  fc
    .tuple(
      index(c.rules.rules.length),
      fc.stringMatching(/^[a-z_]{1,10}$/).filter((n) => n !== "quote"),
    )
    .map(([i, name]): Faulted => {
      const next = clone(c);
      const r = next.rules.rules[i]!;
      r.lesson = `${r.lesson} {${name}}`;
      return {
        case: next,
        fault: `placeholder {${name}} in rules.${i}`,
        expected: {
          file: "rules",
          issue: `rules.${i}.lesson: rule "${r.id}": unknown placeholder {${name}}`,
          exact: true,
        },
      };
    });

/** A later rule reuses an earlier rule's id (Requirement 9.5). */
const duplicateId = (c: Case) =>
  fc
    .tuple(index(c.rules.rules.length), index(c.rules.rules.length))
    .filter(([a, b]) => a !== b)
    .map(([a, b]): Faulted => {
      const [i, j] = a < b ? [a, b] : [b, a];
      const next = clone(c);
      const id = next.rules.rules[i]!.id;
      next.rules.rules[j]!.id = id;
      return {
        case: next,
        fault: `rules.${j} duplicates rules.${i}`,
        expected: {
          file: "rules",
          issue: `rules.${j}.id: duplicate rule id "${id}"`,
          exact: true,
        },
      };
    });

/** Every rule in one category retired (Requirement 9.6). */
const emptiedCategory = (c: Case) =>
  fc.constantFrom(...CATEGORIES).map((category): Faulted => {
    const next = clone(c);
    for (const r of next.rules.rules)
      if (r.category === category) r.retired = true;
    return {
      case: next,
      fault: `category ${category} emptied`,
      expected: {
        file: "rules",
        issue: `rules: no active rule in category "${category}"`,
        exact: true,
      },
    };
  });

/** A pack names a rule id that isn't in the rubric. */
const unknownPackRule = (c: Case) => {
  const ids = new Set(c.rules.rules.map((r) => r.id));
  return fc
    .tuple(
      index(c.packs.length),
      ruleId.filter((id) => !ids.has(id)),
    )
    .map(([p, id]): Faulted => {
      const next = clone(c);
      const pack = next.packs[p]!;
      pack.rules[id] = { strictness: "normal" };
      return {
        case: next,
        fault: `${pack.genre} names unknown ${id}`,
        expected: {
          file: pack.genre,
          issue: `${pack.genre}: unknown rule id "${id}"`,
          exact: true,
        },
      };
    });
};

/** A pack names a retired rule (a fresh retired rule is added to the rubric). */
const retiredPackRule = (c: Case) => {
  const ids = new Set(c.rules.rules.map((r) => r.id));
  return fc
    .tuple(
      index(c.packs.length),
      ruleId
        .filter((id) => !ids.has(id))
        .chain((id) =>
          fc.constantFrom(...CATEGORIES).chain((cat) => rule(id, cat, true)),
        ),
    )
    .map(([p, retired]): Faulted => {
      const next = clone(c);
      next.rules.rules.push(retired);
      const pack = next.packs[p]!;
      pack.rules[retired.id] = { strictness: "gentle" };
      return {
        case: next,
        fault: `${pack.genre} names retired ${retired.id}`,
        expected: {
          file: pack.genre,
          issue: `${pack.genre}: rule "${retired.id}" is retired`,
          exact: true,
        },
      };
    });
};

/** A limit on the wrong pack, or the script pack without words_per_minute (Req. 10.4). */
const misplacedLimit = (c: Case) => {
  const active = c.rules.rules.filter((r) => !r.retired).map((r) => r.id);
  return fc
    .constantFrom(...GENRES)
    .chain((genre) => genrePack(genre, active))
    .chain((pack) => {
      const variants: fc.Arbitrary<Faulted>[] = [];
      const place = (
        mutate: (p: RawGenrePack) => void,
        issue: string,
        fault: string,
      ) => {
        const next = clone(c);
        const faulty = structuredClone(pack);
        mutate(faulty);
        next.packs = [
          ...next.packs.filter((p) => p.genre !== pack.genre),
          faulty,
        ];
        return fc.constant<Faulted>({
          case: next,
          fault: `${pack.genre}: ${fault}`,
          expected: { file: pack.genre, issue, exact: true },
        });
      };
      if (pack.genre !== "social_post") {
        variants.push(
          place(
            (p) => (p.limits.max_chars_by_platform = { x: 280 }),
            "limits.max_chars_by_platform: only the social_post pack has per-platform limits",
            "per-platform limits",
          ),
        );
      }
      if (pack.genre !== "script") {
        variants.push(
          place(
            (p) => (p.limits.words_per_minute = 150),
            "limits.words_per_minute: only the script pack has words_per_minute",
            "words_per_minute",
          ),
        );
      } else {
        variants.push(
          place(
            (p) => delete p.limits.words_per_minute,
            "limits.words_per_minute: the script pack needs words_per_minute",
            "no words_per_minute",
          ),
        );
      }
      return fc.oneof(...variants);
    });
};

const FAULTS = [
  missingField,
  wrongType,
  unknownField,
  badPlaceholder,
  duplicateId,
  emptiedCategory,
  unknownPackRule,
  retiredPackRule,
  misplacedLimit,
];

const faulted = rubric.chain((c) => fc.oneof(...FAULTS.map((f) => f(c))));

function loadError(dir: string): RubricError {
  let caught: unknown;
  try {
    loadRubric(dir);
  } catch (error) {
    caught = error;
  }
  expect(caught, "loadRubric should have thrown").toBeInstanceOf(RubricError);
  return caught as RubricError;
}

describe("Property 12: the rubric loader reports the precise location of an error", () => {
  it("loads every valid rubric and its packs", () => {
    fc.assert(
      fc.property(rubric, (c) =>
        withRubric(c, (dir) => {
          const loaded = loadRubric(dir);
          expect(loaded.rules.size).toBe(c.rules.rules.length);
          expect([...loaded.genres.keys()].sort()).toEqual(
            c.packs.map((p) => p.genre).sort(),
          );
        }),
      ),
      RUNS,
    );
  });

  it("names the file and the one faulty location for any single injected fault", () => {
    fc.assert(
      fc.property(faulted, ({ case: c, expected, fault }) =>
        withRubric(c, (dir) => {
          const file =
            expected.file === "rules"
              ? join(dir, "rules.yaml")
              : join(dir, "genres", `${expected.file}.yaml`);
          const [head, ...lines] = loadError(dir).message.split("\n");
          expect(head, fault).toBe(`Invalid rubric file ${file}:`);
          const issues = lines.map((l) => l.replace(/^ {2}- /, ""));
          expect(issues, fault).toHaveLength(1);
          if (expected.exact) expect(issues[0], fault).toBe(expected.issue);
          else
            expect(
              issues[0]!.startsWith(expected.issue),
              `${fault}: ${issues[0]}`,
            ).toBe(true);
        }),
      ),
      RUNS,
    );
  });
});
