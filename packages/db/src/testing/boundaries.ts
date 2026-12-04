import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// Source scanners for the repository boundary (Requirement 6.8). They take the root and the
// rules as arguments so the tests can run them on a violating fixture as well as on the repo.

const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "coverage"]);

/** Every source file under `root/<top>` for each top-level folder, as posix paths relative to root. */
export function sourceFiles(root: string, tops: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (e) {
      // A top-level folder that doesn't exist in this checkout (or fixture) has no sources.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    for (const name of names) {
      if (SKIPPED_DIRS.has(name) || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (SOURCE_FILE.test(name))
        out.push(relative(root, p).split(sep).join("/"));
    }
  };
  for (const top of tops) walk(join(root, top));
  return out.sort();
}

/** Files (outside `allowed`) whose text matches `pattern`. */
export function filesMatching(
  root: string,
  tops: readonly string[],
  pattern: RegExp,
  allowed: (rel: string) => boolean,
): string[] {
  return sourceFiles(root, tops).filter(
    (rel) => !allowed(rel) && pattern.test(readFileSync(join(root, rel), "utf8")),
  );
}

// `import ... from "x"`, `export ... from "x"` and `import("x")`, with the clause captured.
const IMPORT =
  /\b(?:import|export)\s+(?:type\s+)?([^'"`;]*?)\s*from\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

const SCHEMA_DIR = "packages/db/src/schema";

function isSchemaImport(
  root: string,
  rel: string,
  clause: string | undefined,
  spec: string,
): boolean {
  if (/^@inkwise\/db\/schema(\/|$)/.test(spec)) return true;
  if (spec.includes(`${SCHEMA_DIR}`)) return true;
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const target = relative(root, resolve(root, dirname(rel), spec))
      .split(sep)
      .join("/");
    return target === SCHEMA_DIR || target.startsWith(`${SCHEMA_DIR}/`);
  }
  // The package root re-exports the tables as the `schema` namespace.
  if (spec === "@inkwise/db") {
    if (clause === undefined) return true; // import("@inkwise/db") exposes .schema
    return /\*\s+as\s/.test(clause) || /\{[^}]*\bschema\b/.test(clause);
  }
  return false;
}

/** `file: specifier` for every import of a schema table from a file outside `allowed`. */
export function schemaTableImports(
  root: string,
  tops: readonly string[],
  allowed: (rel: string) => boolean,
): string[] {
  const found: string[] = [];
  for (const rel of sourceFiles(root, tops)) {
    if (allowed(rel)) continue;
    const src = readFileSync(join(root, rel), "utf8");
    for (const m of src.matchAll(IMPORT)) {
      const spec = (m[2] ?? m[3])!;
      if (isSchemaImport(root, rel, m[3] ? undefined : m[1], spec))
        found.push(`${rel}: ${spec}`);
    }
  }
  return found;
}
