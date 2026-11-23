import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { GenrePack, RulesFile, type Rule } from "./schema.ts";

export class RubricError extends Error {
  constructor(file: string, issues: string[]) {
    super(`Invalid rubric file ${file}:\n  - ${issues.join("\n  - ")}`);
    this.name = "RubricError";
  }
}

export interface Rubric {
  version: number;
  /** sha256 of the raw rules file, used in prompt versions and the eval cache key. */
  hash: string;
  rules: ReadonlyMap<string, Rule>;
  genres: ReadonlyMap<string, GenrePack>;
}

function issuesOf(error: {
  issues: { path: PropertyKey[]; message: string }[];
}): string[] {
  return error.issues.map(
    (i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`,
  );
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

/** Loads and validates rubric/rules.yaml and rubric/genres/*.yaml. Throws RubricError. */
export function loadRubric(rubricDir: string): Rubric {
  const rulesPath = join(rubricDir, "rules.yaml");
  const raw = readFileSync(rulesPath, "utf8");
  const parsed = RulesFile.safeParse(parseYaml(rulesPath, raw));
  if (!parsed.success) throw new RubricError(rulesPath, issuesOf(parsed.error));

  const rules = new Map(parsed.data.rules.map((r) => [r.id, r]));
  const genres = new Map<string, GenrePack>();
  const genresDir = join(rubricDir, "genres");
  if (existsSync(genresDir)) {
    for (const file of readdirSync(genresDir)
      .filter((f) => f.endsWith(".yaml"))
      .sort()) {
      const path = join(genresDir, file);
      const pack = GenrePack.safeParse(
        parseYaml(path, readFileSync(path, "utf8")),
      );
      if (!pack.success) throw new RubricError(path, issuesOf(pack.error));
      const unknown = Object.keys(pack.data.rules).filter(
        (id) => !rules.has(id),
      );
      if (unknown.length > 0) {
        throw new RubricError(
          path,
          unknown.map((id) => `unknown rule id "${id}"`),
        );
      }
      if (file !== `${pack.data.genre}.yaml`) {
        throw new RubricError(path, [
          `file name must be ${pack.data.genre}.yaml`,
        ]);
      }
      genres.set(pack.data.genre, pack.data);
    }
  }

  return {
    version: parsed.data.version,
    hash: createHash("sha256").update(raw).digest("hex"),
    rules,
    genres,
  };
}

/** Renders a rule's lesson with the writer's own words. */
export function renderLesson(rule: Rule, quote: string): string {
  return rule.lesson.replaceAll("{quote}", `"${quote}"`);
}
