import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cacheKey, EvalCache } from "./cache.ts";

const base = { route: "grammar", promptVersion: "grammar@v1+aaaa", model: "gemini-4-neon", config: { t: "LOW" }, input: { target: "x" }, run: 0 };

describe("eval cache key", () => {
  it("doesn't depend on object key order", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.integer()), (cfg) => {
        const reversed = Object.fromEntries(Object.entries(cfg).reverse());
        expect(cacheKey({ ...base, config: cfg })).toBe(cacheKey({ ...base, config: reversed }));
      }),
    );
  });

  it("changes when any part that can change the answer changes", () => {
    const k = cacheKey(base);
    for (const changed of [
      { ...base, promptVersion: "grammar@v2+bbbb" },
      { ...base, model: "gemini-4-hydrogen" },
      { ...base, config: { t: "MEDIUM" } },
      { ...base, input: { target: "y" } },
      { ...base, run: 1 },
    ]) {
      expect(cacheKey(changed)).not.toBe(k);
    }
  });

  it("stores and returns results", () => {
    const cache = new EvalCache(join(mkdtempSync(join(tmpdir(), "evc-")), "c"));
    const key = cacheKey(base);
    expect(cache.get(key)).toBeUndefined();
    cache.set(key, { ok: true });
    expect(cache.get(key)).toEqual({ ok: true });
  });
});
