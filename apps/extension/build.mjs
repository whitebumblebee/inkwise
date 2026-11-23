import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync } from "node:fs";

// Bundles the extension into dist/ (load unpacked from there). No remote code, no eval.
mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["src/service-worker.ts"],
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  minify: true,
});
cpSync("manifest.json", "dist/manifest.json");

// Guard: the built extension must not contain anything that looks like a key or secret name.
const out = readFileSync("dist/service-worker.js", "utf8");
for (const bad of [/AIza[0-9A-Za-z_-]{20,}/, /sk-[A-Za-z0-9]{20,}/, /GEMINI_API_KEY|AUTH_SECRET|SYNC_JWT_SECRET|DATABASE_URL/]) {
  if (bad.test(out)) {
    console.error(`extension bundle contains a secret-like string matching ${bad}`);
    process.exit(1);
  }
}
console.log("extension built to apps/extension/dist");
