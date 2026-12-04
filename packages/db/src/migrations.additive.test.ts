import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrationsFolder } from "./testing/pglite.ts";

// Requirement 5.10 (and db steering "Migrations are additive"): migration 0000 never changes,
// and no migration drops a table or column or renames anything.

/** sha256 of drizzle/0000_cloudy_the_fallen.sql as committed in Session 0 (f3f6b9c). */
const PINNED_0000 = {
  file: "0000_cloudy_the_fallen.sql",
  sha256: "8e1e1b83dbd5da744a697c79272783cbf398b74d5863ed49b309b5b8e9d3bb88",
};

/**
 * The SQL with comments removed and double-quoted identifiers blanked, so that only code
 * is scanned. Handled false positives:
 * - `-- ...` and nested `/* ... *\/` comments (including Drizzle's `--> statement-breakpoint`)
 *   are removed, so a comment that mentions "drop table" or "rename" is not flagged.
 * - A quoted identifier such as `"rename"` or `"drop table"` becomes `"_"`.
 * - Word boundaries keep `rename_count`, `DROP POLICY`, `DROP INDEX` and `DROP DEFAULT`
 *   from matching.
 * Deliberately NOT stripped, to keep the check strict:
 * - single-quoted string literals, because `EXECUTE 'DROP TABLE ...'` in a DO block runs;
 * - dollar-quoted bodies (`DO $$ ... $$`), which are executed code.
 * A literal such as `COMMENT ON ... IS 'rename later'` is therefore flagged; reword it.
 */
function sqlCode(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
    } else if (two === "/*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      }
      out += " ";
    } else if (sql[i] === "'") {
      // Keep the literal's content (see above); '' is an escaped quote.
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (sql[i] === '"') {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === '"' && sql[j + 1] !== '"')) j += sql[j] === '"' ? 2 : 1;
      out += '"_"';
      i = j + 1;
    } else {
      out += sql[i];
      i++;
    }
  }
  return out;
}

const DESTRUCTIVE: [string, RegExp][] = [
  ["DROP COLUMN", /\bdrop\s+column\b/i],
  ["DROP TABLE", /\bdrop\s+table\b/i],
  ["RENAME", /\brename\b/i],
];

/** Every destructive statement in every `*.sql` file of a migrations folder. */
function destructiveStatements(folder: string): string[] {
  const found: string[] = [];
  for (const file of readdirSync(folder).filter((f) => f.endsWith(".sql")).sort()) {
    const code = sqlCode(readFileSync(join(folder, file), "utf8"));
    for (const [name, re] of DESTRUCTIVE) if (re.test(code)) found.push(`${file}: ${name}`);
  }
  return found;
}

describe("migrations are additive", () => {
  it("migration 0000 is unchanged (hash pinned)", () => {
    const sql = readFileSync(join(migrationsFolder, PINNED_0000.file));
    expect(createHash("sha256").update(sql).digest("hex")).toBe(PINNED_0000.sha256);
  });

  it("the journal still starts with migration 0000", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    expect(journal.entries[0]).toMatchObject({ idx: 0, tag: PINNED_0000.file.replace(/\.sql$/, "") });
  });

  it("scans every migration file (guards against an empty folder)", () => {
    const files = readdirSync(migrationsFolder).filter((f) => f.endsWith(".sql"));
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  it("no migration drops a column or table or renames anything", () => {
    expect(destructiveStatements(migrationsFolder)).toEqual([]);
  });

  it("flags a migration that drops a column, drops a table or renames", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkwise-additive-"));
    try {
      cpSync(migrationsFolder, dir, { recursive: true });
      writeFileSync(join(dir, "9001_bad.sql"), `ALTER TABLE "document" DROP COLUMN "word_count";`);
      writeFileSync(join(dir, "9002_bad.sql"), `drop\n  table if exists "book";`);
      writeFileSync(join(dir, "9003_bad.sql"), `ALTER TABLE "book" RENAME TO "books";`);
      writeFileSync(
        join(dir, "9004_bad.sql"),
        `DO $$ BEGIN EXECUTE 'ALTER TYPE "genre" RENAME VALUE ''blog'' TO ''post'''; END $$;`,
      );
      expect(destructiveStatements(dir)).toEqual([
        "9001_bad.sql: DROP COLUMN",
        "9002_bad.sql: DROP TABLE",
        "9003_bad.sql: RENAME",
        "9004_bad.sql: RENAME",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not flag comments, quoted identifiers, DROP POLICY, DROP INDEX or rename_ words", () => {
    const sql = [
      `-- we never DROP TABLE or RENAME here`,
      `/* DROP COLUMN /* nested */ still a comment */`,
      `--> statement-breakpoint`,
      `DROP POLICY IF EXISTS "book_own" ON "book";`,
      `DROP INDEX IF EXISTS "book_idx";`,
      `ALTER TABLE "book" ALTER COLUMN "genre" DROP DEFAULT;`,
      `ALTER TABLE "book" ADD COLUMN "rename_count" integer;`,
      `ALTER TABLE "book" ADD COLUMN "drop table" text;`,
      `SELECT '--not a comment' AS x;`,
    ].join("\n");
    const code = sqlCode(sql);
    for (const [name, re] of DESTRUCTIVE) expect(re.test(code), name).toBe(false);
    // Removing comments did not swallow code after a '--' inside a string literal.
    expect(code).toContain("AS x;");
  });
});
