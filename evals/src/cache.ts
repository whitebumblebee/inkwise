import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Eval result cache. The key covers everything that can change an answer: route, prompt
 * version (which already hashes the rubric it renders), model, generation config, the
 * item's input and the run index. Unchanged items are never paid for twice.
 */
export interface CacheKeyParts {
  route: string;
  promptVersion: string;
  model: string;
  config: unknown;
  input: unknown;
  run: number;
}

export function cacheKey(parts: CacheKeyParts): string {
  return createHash("sha256").update(stableJson(parts)).digest("hex");
}

/** JSON with sorted keys, so key order never changes the hash. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export class EvalCache {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  private path(key: string) {
    return join(this.dir, `${key.slice(0, 2)}/${key}.json`);
  }
  get<T>(key: string): T | undefined {
    const p = this.path(key);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : undefined;
  }
  set(key: string, value: unknown): void {
    const p = this.path(key);
    mkdirSync(join(this.dir, key.slice(0, 2)), { recursive: true });
    writeFileSync(p, JSON.stringify(value));
  }
}
