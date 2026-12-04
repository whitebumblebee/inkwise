import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  ModelSuggestion,
  REVIEW_STATUS_COPY,
  ReviewResponse,
  Suggestion,
} from "./index.ts";

/**
 * Keeps docs/contracts/suggestion.md in step with the Zod schemas (Requirement 11.3).
 * Field lists come from the schemas' `.shape` and from the document's tables; neither is
 * duplicated here.
 */
const docPath = resolve(
  import.meta.dirname,
  "../../../../docs/contracts/suggestion.md",
);
const doc = readFileSync(docPath, "utf8");

/** Splits the document into `## ` sections keyed by heading text. */
function sections(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = markdown.split(/^## /m).slice(1);
  for (const part of parts) {
    const newline = part.indexOf("\n");
    out.set(part.slice(0, newline).trim(), part.slice(newline + 1));
  }
  return out;
}

/** Table rows whose first cell is a backticked name: ``| `name` | rest |``. */
function tableRows(section: string): [string, string[]][] {
  const rows: [string, string[]][] = [];
  for (const line of section.split("\n")) {
    const match = /^\|\s*`([^`]+)`\s*\|(.*)\|\s*$/.exec(line);
    if (!match) continue;
    const name = match[1] as string;
    const rest = (match[2] as string).split(/(?<!\\)\|/).map((c) => c.trim());
    rows.push([name, rest]);
  }
  return rows;
}

function jsonExamples(section: string): unknown[] {
  return [...section.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) =>
    JSON.parse(m[1] as string),
  );
}

const bySection = sections(doc);

function section(heading: string): string {
  const body = bySection.get(heading);
  if (body === undefined)
    throw new Error(`docs/contracts/suggestion.md has no "## ${heading}"`);
  return body;
}

const schemas: [string, z.ZodObject][] = [
  ["ModelSuggestion", ModelSuggestion],
  ["Suggestion", Suggestion],
  ["ReviewResponse", ReviewResponse],
];

describe("docs/contracts/suggestion.md matches the contract schemas", () => {
  it("documents exactly the schemas that exist, each under a '## Schema:' heading", () => {
    const documented = [...bySection.keys()]
      .filter((h) => h.startsWith("Schema: "))
      .map((h) => h.slice("Schema: ".length));
    expect(documented.sort()).toEqual(schemas.map(([name]) => name).sort());
  });

  for (const [name, schema] of schemas) {
    describe(name, () => {
      const body = section(`Schema: ${name}`);

      it("has one table row per schema field, and no others", () => {
        const rows = tableRows(body).map(([field]) => field);
        expect(new Set(rows).size, "duplicate rows").toBe(rows.length);
        expect(rows.sort()).toEqual(Object.keys(schema.shape).sort());
      });

      it("fills Type, Limits and Meaning for every row", () => {
        for (const [field, cells] of tableRows(body)) {
          expect(cells, field).toHaveLength(3);
          for (const cell of cells) expect(cell, field).not.toBe("");
        }
      });

      it("has exactly one JSON example, and it parses with the schema", () => {
        const examples = jsonExamples(body);
        expect(examples).toHaveLength(1);
        const parsed = schema.safeParse(examples[0]);
        expect(parsed.error?.issues ?? []).toEqual([]);
      });
    });
  }

  it("the status copy table equals REVIEW_STATUS_COPY", () => {
    const rows = tableRows(section("Status copy")).map(([status, cells]) => [
      status,
      cells.join(" | "),
    ]);
    expect(Object.fromEntries(rows)).toEqual(REVIEW_STATUS_COPY);
    expect(rows).toHaveLength(Object.keys(REVIEW_STATUS_COPY).length);
  });
});
