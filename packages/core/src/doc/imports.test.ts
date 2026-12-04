import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Requirement 12.2: the shared document schema runs in the browser, the sync server and the
// seed, so its runtime sources may import only prosemirror-model, yjs and each other.
const ALLOWED = new Set(["prosemirror-model", "yjs"]);

const SPECIFIER =
  /(?:\bimport\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?|\bexport\s+(?:type\s+)?[^'"]*?\sfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

function disallowedImports(dir: string): string[] {
  const found: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    // Comments are prose ("a Doc_Schema document."), not code: strip them before scanning.
    const src = readFileSync(join(dir, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'])\/\/.*$/gm, "$1");
    for (const m of src.matchAll(SPECIFIER)) {
      const spec = m[1]!;
      if (spec.startsWith("./") || spec.startsWith("../")) continue;
      if (!ALLOWED.has(spec)) found.push(`${file}: ${spec}`);
    }
    for (const g of [
      "window",
      "document",
      "navigator",
      "localStorage",
      "indexedDB",
    ]) {
      if (new RegExp(`\\b(?:globalThis\\.)?${g}\\s*\\.`).test(src))
        found.push(`${file}: ${g}`);
    }
  }
  return found;
}

describe("doc/ imports", () => {
  it("imports only prosemirror-model, yjs and relative paths, and no browser globals", () => {
    const sources = readdirSync(import.meta.dirname).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    expect(sources).toEqual(
      expect.arrayContaining([
        "schema.ts",
        "validate.ts",
        "words.ts",
        "index.ts",
      ]),
    );
    expect(disallowedImports(import.meta.dirname)).toEqual([]);
  });

  it("catches each kind of forbidden import in a violating fixture", () => {
    const dir = mkdtempSync(join(tmpdir(), "doc-imports-"));
    writeFileSync(
      join(dir, "bad.ts"),
      [
        'import { gateway } from "@inkwise/ai";',
        'import type { Db } from "@inkwise/db";',
        'export { x } from "prosemirror-view";',
        'const y = await import("node:fs");',
        'import "./ok.ts";',
        'import { Schema } from "prosemirror-model";',
        "const w = window.innerWidth;",
        "// a comment about the document. is fine",
        "/** and window. in a block comment too */",
      ].join("\n"),
    );
    expect(disallowedImports(dir).sort()).toEqual(
      [
        "bad.ts: @inkwise/ai",
        "bad.ts: @inkwise/db",
        "bad.ts: node:fs",
        "bad.ts: prosemirror-view",
        "bad.ts: window",
      ].sort(),
    );
  });
});
