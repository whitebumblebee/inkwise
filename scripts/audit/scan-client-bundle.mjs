#!/usr/bin/env node
// Fails when anything shipped to a browser or the extension holds a key or secret
// (Requirement 13.13). `pnpm build` runs it after every workspace builds.
//
// Usage: node scripts/audit/scan-client-bundle.mjs [dir ...]
//   With no dirs it scans apps/web/.next/static and apps/extension/dist.
// Exit codes: 0 clean, 1 something found, 2 nothing to scan.
//
// It prints file names and the check's name only, never the matching text, so a leaked
// secret is not copied into build logs.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Server-only variable names. Their names alone in a bundle mean server code leaked. */
export const SECRET_NAMES = [
  "GEMINI_API_KEY",
  "AUTH_SECRET",
  "AUTH_RESEND_KEY",
  "AUTH_GOOGLE_SECRET",
  "SYNC_JWT_SECRET",
  "DATABASE_URL",
  "LOCAL_KEK_BASE64",
];

/** Key-shaped values: each provider's documented prefix and length. */
export const KEY_PATTERNS = [
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: "Anthropic key", re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "OpenAI-style key", re: /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  {
    name: "Resend key",
    re: /(?<![A-Za-z0-9_$])re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}/,
  },
  { name: "Postgres URL", re: /postgres(?:ql)?:\/\/[^"'`\s/]+:[^"'`\s@]+@/ },
  { name: "Private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    name: "Secret variable name",
    re: new RegExp(`\\b(?:${SECRET_NAMES.join("|")})\\b`),
  },
];

/** Shannon entropy in bits per character. */
export function entropy(s) {
  const counts = new Map();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * A quoted literal that looks like a generated secret: either 32+ base64 / base64url
 * characters mixing upper case, lower case and digits with ≥ 4.3 bits of entropy per
 * character, or 64+ hex characters with ≥ 3.3 bits. Measured on 5,000 samples each:
 * `openssl rand -base64 32` scores 4.36 at the lowest (median 4.85), `rand -hex 32` 3.50 at
 * the lowest; the longest literals in today's web bundle score 4.11 at most.
 */
const QUOTED = /["'`]([A-Za-z0-9+/_=-]{32,})["'`]/g;
export function looksLikeSecret(s) {
  if (/^[0-9a-f]+$/i.test(s)) return s.length >= 64 && entropy(s) >= 3.3;
  const body = s.replace(/=+$/, "");
  return (
    body.length >= 32 &&
    /[A-Z]/.test(body) &&
    /[a-z]/.test(body) &&
    /[0-9]/.test(body) &&
    entropy(body) >= 4.3
  );
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, entry.name);
    if (entry.isDirectory()) yield* files(p);
    else if (entry.isFile()) yield p;
  }
}

/**
 * Scans `dirs`. `env` supplies the real secret values to look for verbatim (any of
 * SECRET_NAMES set to 16+ characters), so a leak is caught whatever its shape.
 * Returns `[{ file, check }]`, never the matched text.
 */
export function scan(dirs, env = process.env) {
  const values = SECRET_NAMES.map((name) => ({
    name,
    value: env[name],
  })).filter((v) => typeof v.value === "string" && v.value.length >= 16);
  const findings = [];
  for (const dir of dirs) {
    for (const file of files(dir)) {
      if (statSync(file).size > 50 * 1024 * 1024) continue;
      const text = readFileSync(file, "latin1");
      const add = (check) => findings.push({ file, check });
      for (const { name, re } of KEY_PATTERNS) if (re.test(text)) add(name);
      for (const { name, value } of values)
        if (text.includes(value)) add(`value of ${name}`);
      for (const m of text.matchAll(QUOTED)) {
        if (looksLikeSecret(m[1])) {
          add("High-entropy string");
          break;
        }
      }
    }
  }
  return findings;
}

function main(argv) {
  const defaults = ["apps/web/.next/static", "apps/extension/dist"].map((d) =>
    resolve(root, d),
  );
  const dirs = (argv.length ? argv.map((d) => resolve(d)) : defaults).filter(
    (d) => existsSync(d),
  );
  if (dirs.length === 0) {
    console.error("nothing built to scan (run pnpm build)");
    return 2;
  }
  const findings = scan(dirs);
  const show = (p) => (p.startsWith(root) ? relative(root, p) : p);
  if (findings.length) {
    for (const { file, check } of findings)
      console.log("FOUND " + check + " in " + show(file));
    console.error(
      "client bundle scan: FAILED. Secrets must stay on the server (13.13).",
    );
    return 1;
  }
  console.log("client bundle scan: clean (" + dirs.map(show).join(", ") + ")");
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
