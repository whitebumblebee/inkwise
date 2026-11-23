import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const PromptFrontMatter = z
  .object({
    route: z.string().min(1),
    version: z.number().int().positive(),
    models: z.array(z.string().min(1)).min(1),
    thinking: z.enum(["LOW", "MEDIUM", "HIGH", "XHIGH"]),
    max_output_tokens: z.number().int().positive(),
    timeout_ms: z.number().int().positive(),
    schema: z.string().min(1),
    eval: z.string().min(1),
  })
  .strict();
export type PromptFrontMatter = z.infer<typeof PromptFrontMatter>;

export interface PromptFile {
  path: string;
  meta: PromptFrontMatter;
  /** Sections split on "## " headings: system, then the rest in order. */
  system: string;
  template: string;
  /** sha256 of the whole file. */
  fileHash: string;
}

const FRONT = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

export function parsePromptFile(path: string, raw: string): PromptFile {
  const m = FRONT.exec(raw);
  if (!m) throw new Error(`${path}: missing front matter`);
  const meta = PromptFrontMatter.parse(parse(m[1]!));
  const expected = `v${meta.version}.md`;
  if (!path.endsWith(`${meta.route}/${expected}`)) {
    throw new Error(`${path}: front matter says ${meta.route}/${expected}`);
  }
  const body = m[2]!;
  const [system, ...rest] = body.split(/^## Template\s*$/m);
  if (rest.length !== 1) throw new Error(`${path}: needs exactly one "## Template" heading`);
  return {
    path,
    meta,
    system: system!.replace(/^## System\s*$/m, "").trim(),
    template: rest[0]!.trim(),
    fileHash: createHash("sha256").update(raw).digest("hex"),
  };
}

export function loadPrompt(promptsDir: string, route: string, version: number): PromptFile {
  const path = join(promptsDir, route, `v${version}.md`);
  return parsePromptFile(path, readFileSync(path, "utf8"));
}

/** `<route>@v<N>+<sha8>` where the hash covers the prompt file and the rubric it renders. */
export function promptVersion(prompt: PromptFile, rubricHash: string): string {
  const h = createHash("sha256").update(prompt.fileHash).update(rubricHash).digest("hex");
  return `${prompt.meta.route}@v${prompt.meta.version}+${h.slice(0, 8)}`;
}

export function listPromptFiles(promptsDir: string): string[] {
  if (!existsSync(promptsDir)) return [];
  return readdirSync(promptsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      readdirSync(join(promptsDir, d.name))
        .filter((f) => /^v\d+\.md$/.test(f))
        .map((f) => `${d.name}/${f}`),
    )
    .sort();
}

/** The lock maps "<route>/v<N>.md" to its file hash. A changed hash means an edited version. */
export function computeLock(promptsDir: string): Record<string, string> {
  return Object.fromEntries(
    listPromptFiles(promptsDir).map((rel) => [
      rel,
      createHash("sha256").update(readFileSync(join(promptsDir, rel), "utf8")).digest("hex"),
    ]),
  );
}

/** Fills {{name}} placeholders. Unknown or missing placeholders are errors. */
export function render(template: string, values: Record<string, string>): string {
  const used = new Set<string>();
  const out = template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`prompt placeholder {{${name}}} has no value`);
    used.add(name);
    return value;
  });
  const unused = Object.keys(values).filter((k) => !used.has(k));
  if (unused.length > 0) throw new Error(`values not used by the template: ${unused.join(", ")}`);
  return out;
}

/**
 * Wraps user-derived text in a nonce-tagged data block. The closing tag can't appear
 * inside, so the text can't end the block early and smuggle instructions after it.
 */
export function dataBlock(id: string, nonce: string, text: string): string {
  const tag = `${id}-${nonce}`;
  const safe = text.replaceAll(`</data id="${tag}">`, `</data id="${tag}" (escaped)>`);
  return `<data id="${tag}">\n${safe}\n</data id="${tag}">`;
}
