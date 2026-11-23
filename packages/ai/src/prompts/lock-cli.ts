import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { computeLock } from "./index.ts";

// `pnpm prompts:lock` — records the hash of every prompt version in prompts/prompts.lock.json.
const dir = resolve(import.meta.dirname, "../../../../prompts");
const lock = computeLock(dir);
writeFileSync(resolve(dir, "prompts.lock.json"), JSON.stringify(lock, null, 2) + "\n");
console.log(`prompts.lock.json: ${Object.keys(lock).length} prompt versions`);
