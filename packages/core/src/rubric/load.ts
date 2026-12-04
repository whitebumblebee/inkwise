import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { GenrePack, RulesFile, type Rule } from "./schema.ts";

/** A rubric file failed to load. The message starts with the file path. */
export class RubricError extends Error {
  constructor(file: string, issues: string[]) {
    super(`Invalid rubric file ${file}:\n  - ${issues.join("\n  - ")}`);
    this.name = "RubricError";
  }
}

export interface Rubric {
  version: number;
  /**
   * sha256 over rules.yaml, then every genre file in name order (name and bytes). Used in
   * prompt versions and the eval cache key, so any rubric or pack change changes both.
   * With no genre files it is the sha256 of rules.yaml alone.
   */
  hash: string;
  rules: ReadonlyMap<string, Rule>;
  genres: ReadonlyMap<string, GenrePack>;
  /** sha256 of each genre file's bytes, keyed by genre. */
  packHash: ReadonlyMap<string, string>;
}

interface Issue {
  code?: string;
  path: PropertyKey[];
  message: string;
  keys?: string[];
}

/** One line per issue, `<path>: <message>`, e.g. `rules.2.lesson: ...` (Requirement 9.4). */
function issuesOf(error: { issues: Issue[] }): string[] {
  return error.issues.flatMap((i) => {
    const at = (path: PropertyKey[]) => path.map(String).join(".") || "(root)";
    if (i.code === "unrecognized_keys" && i.keys) {
      return i.keys.map((k) => `${at([...i.path, k])}: unknown field`);
    }
    return [`${at(i.path)}: ${i.message}`];
  });
}

function parseYaml(file: string, raw: string): unknown {
  try {
    return parse(raw);
  } catch (error) {
    throw new RubricError(file, [
      error instanceof Error ? error.message : String(error),
    ]);
  }
}

const sha256 = (data: string) =>
  createHash("sha256").update(data).digest("hex");

/** Loads and validates rubric/rules.yaml and rubric/genres/*.yaml. Throws RubricError. */
export function loadRubric(rubricDir: string): Rubric {
  const rulesPath = join(rubricDir, "rules.yaml");
  const raw = readFileSync(rulesPath, "utf8");
  const parsed = RulesFile.safeParse(parseYaml(rulesPath, raw));
  if (!parsed.success) throw new RubricError(rulesPath, issuesOf(parsed.error));

  const rules = new Map(parsed.data.rules.map((r) => [r.id, r]));
  const genres = new Map<string, GenrePack>();
  const packHash = new Map<string, string>();
  const hash = createHash("sha256").update(raw);

  const genresDir = join(rubricDir, "genres");
  if (existsSync(genresDir)) {
    for (const file of readdirSync(genresDir)
      .filter((f) => f.endsWith(".yaml"))
      .sort()) {
      const path = join(genresDir, file);
      const bytes = readFileSync(path, "utf8");
      const pack = GenrePack.safeParse(parseYaml(path, bytes));
      if (!pack.success) throw new RubricError(path, issuesOf(pack.error));
      const { genre } = pack.data;
      if (file !== `${genre}.yaml`) {
        throw new RubricError(path, [`file name must be ${genre}.yaml`]);
      }
      const problems = Object.keys(pack.data.rules).flatMap((id) => {
        const rule = rules.get(id);
        if (!rule) return [`${genre}: unknown rule id "${id}"`];
        if (rule.retired) return [`${genre}: rule "${id}" is retired`];
        return [];
      });
      if (problems.length > 0) throw new RubricError(path, problems);

      genres.set(genre, pack.data);
      packHash.set(genre, sha256(bytes));
      // Length-prefixed framing, so moving bytes between files can't keep the hash.
      hash
        .update(`\0genres/${file}\0${Buffer.byteLength(bytes)}\0`)
        .update(bytes);
    }
  }

  return {
    version: parsed.data.version,
    hash: hash.digest("hex"),
    rules,
    genres,
    packHash,
  };
}

/** The ids of every rule that is not retired. */
export function activeRuleIds(rubric: Pick<Rubric, "rules">): Set<string> {
  return new Set(
    [...rubric.rules.values()].filter((r) => !r.retired).map((r) => r.id),
  );
}

/** Renders a rule's lesson with the writer's own words. */
export function renderLesson(rule: Rule, quote: string): string {
  return rule.lesson.replaceAll("{quote}", `"${quote}"`);
}
