import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");

describe("design tokens", () => {
  it("the app's tokens.css is an exact copy of docs/design/tokens.css", () => {
    const design = readFileSync(resolve(root, "docs/design/tokens.css"), "utf8");
    const app = readFileSync(resolve(import.meta.dirname, "tokens.css"), "utf8");
    expect(app, "copy docs/design/tokens.css to apps/web/src/styles/tokens.css").toBe(design);
  });

  it("every colour token in tokens.css is exposed to Tailwind", () => {
    const design = readFileSync(resolve(root, "docs/design/tokens.css"), "utf8");
    const globals = readFileSync(resolve(import.meta.dirname, "globals.css"), "utf8");
    const rootBlock = design.slice(design.indexOf(":root {"), design.indexOf("}", design.indexOf(":root {")));
    const colours = [...rootBlock.matchAll(/--((?:ink|cat)-[a-z-]+):\s*#/g)].map((m) => m[1]!);
    expect(colours.length).toBeGreaterThan(30);
    for (const token of colours) expect(globals, `--${token} has no Tailwind colour`).toContain(`var(--${token})`);
  });
});
