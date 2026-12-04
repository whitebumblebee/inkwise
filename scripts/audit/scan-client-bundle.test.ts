import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "scan-client-bundle.sh");
const made: string[] = [];

/** A temporary "built bundle" holding one chunk with `content`. */
function bundle(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "inkwise-scan-"));
  made.push(dir);
  mkdirSync(join(dir, "chunks"));
  writeFileSync(join(dir, "chunks", "app.js"), `(()=>{const a=1;${content};return a})();`);
  return dir;
}

function scan(dirs: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, ...dirs], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

const alnum = (n: number) => randomBytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);

afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("client bundle scan (13.13)", () => {
  it("passes a bundle with ordinary code, words and short hashes", () => {
    const dir = bundle('const u="/_next/static/chunks/8f3a9c2e1b7d.js",m="Suggestions will retry",id="a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0"');
    const r = scan([dir]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("clean");
  });

  const leaks: [string, string][] = [
    ["Secret variable name", 'process.env.GEMINI_API_KEY'],
    ["Secret variable name", 'e["AUTH_SECRET"]'],
    ["Secret variable name", "x.AUTH_RESEND_KEY"],
    ["Secret variable name", 'n("AUTH_GOOGLE_SECRET")'],
    ["Google API key", `k="AIza${alnum(35)}"`],
    ["Resend key", `k="re_${alnum(8)}_${alnum(24)}"`],
    ["OpenAI-style key", `k="sk-${alnum(40)}"`],
    ["Postgres URL", 'u="postgresql://inkwise_app:hunter2hunter2@ep-x.neon.tech/db"'],
    ["Private key", 'p="-----BEGIN PRIVATE KEY-----"'],
    ["High-entropy string", `s="${randomBytes(32).toString("base64")}"`],
    ["High-entropy string", `s='${randomBytes(32).toString("hex")}'`],
  ];

  it.each(leaks)("fails on a %s without printing it", (check, content) => {
    const dir = bundle(content);
    const r = scan([dir]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`FOUND ${check} in`);
    expect(r.out).toContain("app.js");
    const secret = content.match(/["']([^"']+)["']/)?.[1];
    if (secret) expect(r.out).not.toContain(secret);
  });

  it("fails when the real value of a server secret appears, whatever its shape", () => {
    const value = "correct-horse-battery-staple-long-passphrase";
    const dir = bundle(`const t="${value}"`);
    expect(scan([dir]).code).toBe(0); // not key-shaped: only the value check can catch it
    const r = scan([dir], { AUTH_SECRET: value });
    expect(r.code).toBe(1);
    expect(r.out).toContain("FOUND value of AUTH_SECRET in");
    expect(r.out).not.toContain(value);
  });

  it("refuses to report clean when there is nothing to scan", () => {
    const r = scan([join(tmpdir(), "inkwise-scan-does-not-exist")]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("nothing built to scan");
  });
});
