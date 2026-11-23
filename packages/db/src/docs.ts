import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { isTable } from "drizzle-orm";
import * as schema from "./schema/index.ts";

/**
 * Generates docs/data-model.md from the Drizzle schema. Run by `pnpm db:docs` and by the
 * Kiro File Save hook on packages/db/src/schema/**, so the doc never drifts from the code.
 */
export function renderDataModel(): string {
  const tables = (
    Object.values(schema).filter((v) => isTable(v)) as unknown as PgTable[]
  ).map((t) => getTableConfig(t));
  tables.sort((a, b) => a.name.localeCompare(b.name));
  const lines = [
    "# Data model",
    "",
    "Generated from `packages/db/src/schema/` by `pnpm db:docs`. Do not edit by hand.",
    "",
    "Columns ending `_enc` hold AES-256-GCM ciphertext (per-user data key, see `@inkwise/core/crypto`).",
    "",
    "| Table | user_id | workspace_id | Encrypted columns |",
    "|---|---|---|---|",
  ];
  for (const t of tables) {
    const names = t.columns.map((c) => c.name);
    const userCol = t.columns.find((c) => c.name === "user_id");
    lines.push(
      `| \`${t.name}\` | ${userCol ? (userCol.notNull ? "yes" : "nullable") : "**no**"} | ${names.includes("workspace_id") ? "yes" : "—"} | ${names.filter((n) => n.endsWith("_enc")).join(", ") || "—"} |`,
    );
  }
  for (const t of tables) {
    lines.push(
      "",
      `## ${t.name}`,
      "",
      "| Column | Type | Null | Default | References |",
      "|---|---|---|---|---|",
    );
    for (const c of t.columns) {
      const fk = t.foreignKeys.find((f) =>
        f.reference().columns.some((col) => col.name === c.name),
      );
      const ref = fk
        ? `${getTableConfig(fk.reference().foreignTable).name}.${fk.reference().foreignColumns[0]?.name} (on delete ${fk.onDelete ?? "no action"})`
        : "";
      const def = c.hasDefault
        ? c.default !== undefined
          ? String(c.default)
          : "sql"
        : "";
      lines.push(
        `| ${c.name}${c.primary ? " (pk)" : ""} | ${c.getSQLType()} | ${c.notNull ? "no" : "yes"} | ${def} | ${ref} |`,
      );
    }
    if (t.indexes.length > 0) {
      lines.push(
        "",
        "Indexes: " + t.indexes.map((i) => `\`${i.config.name}\``).join(", "),
      );
    }
  }
  return lines.join("\n") + "\n";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = resolve(import.meta.dirname, "../../../docs/data-model.md");
  writeFileSync(out, renderDataModel());
  console.log(`wrote ${out}`);
}
