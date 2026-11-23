import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SITES } from "./sites.ts";

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../manifest.json"), "utf8"));

describe("extension manifest (extension steering)", () => {
  it("is MV3 with a module service worker", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background).toEqual({ service_worker: "service-worker.js", type: "module" });
  });

  it("asks for no host access up front; each site is optional and requested when turned on", () => {
    expect(manifest.host_permissions).toEqual([]);
    expect(manifest.content_scripts).toBeUndefined();
    expect([...manifest.optional_host_permissions].sort()).toEqual(Object.values(SITES).sort());
  });

  it("never asks for broad permissions", () => {
    const all = JSON.stringify(manifest);
    for (const p of ["<all_urls>", "tabs", "webRequest", "scripting", "cookies", "history"]) {
      expect(manifest.permissions).not.toContain(p);
    }
    expect(all).not.toContain("<all_urls>");
  });
});
