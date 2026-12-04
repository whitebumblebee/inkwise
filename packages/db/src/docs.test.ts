import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { renderDataModel } from "./docs.ts";
import * as schema from "./schema/index.ts";
import { encryptedColumns } from "./schema/registry.ts";

// Requirement 5.12: docs/data-model.md is the generator's output and lists every table,
// column and Encrypted_Column, with SQL defaults printed as SQL.
const docPath = resolve(import.meta.dirname, "../../../docs/data-model.md");
const tables = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t));

describe("docs/data-model.md", () => {
  const rendered = renderDataModel();

  it("prints SQL defaults as SQL, never as [object Object]", () => {
    expect(rendered).not.toContain("[object Object]");
    // created_at uses defaultNow(), which is the SQL default now().
    expect(rendered).toMatch(/^\| created_at \| timestamp with time zone \| no \| now\(\) \|/m);
    // Plain value defaults still print as values.
    expect(rendered).toMatch(/^\| name \| text \| no \| Personal \|/m);
    expect(rendered).toMatch(/^\| status \| suggestion_status \| no \| open \|/m);
  });

  it("has a section for every table and a row for every column", () => {
    for (const t of tables) {
      const section = rendered.split(`\n## ${t.name}\n`)[1]?.split("\n## ")[0];
      expect(section, `section for ${t.name}`).toBeDefined();
      for (const c of t.columns) {
        expect(section, `${t.name}.${c.name}`).toMatch(
          new RegExp(`^\\| ${c.name}( \\(pk\\))? \\| `, "m"),
        );
      }
    }
  });

  it("lists every Encrypted_Column in the summary table", () => {
    for (const [table, cols] of Object.entries(encryptedColumns())) {
      expect(rendered).toContain(`| \`${table}\` |`);
      expect(rendered).toMatch(new RegExp(`^\\| \`${table}\` \\|.*\\| ${cols.join(", ")} \\|$`, "m"));
    }
  });

  it("the committed file equals the generator output (run `pnpm db:docs` after a schema change)", () => {
    expect(readFileSync(docPath, "utf8")).toBe(rendered);
  });
});
