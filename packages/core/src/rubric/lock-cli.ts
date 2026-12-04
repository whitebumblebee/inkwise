import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadRubric } from "./load.ts";
import { emptyLock, parseLock, serializeLock, updateLock } from "./lock.ts";

// `pnpm rubric:lock` — adds new rule ids to rubric/rules.lock.json and marks retired ones.
// It never removes or un-retires an id (design §6).
const dir = resolve(import.meta.dirname, "../../../../rubric");
const path = resolve(dir, "rules.lock.json");
const before = existsSync(path) ? parseLock(readFileSync(path, "utf8")) : emptyLock();
const lock = updateLock(before, loadRubric(dir).rules.values());
writeFileSync(path, serializeLock(lock));
const ids = Object.values(lock.rules);
const retired = ids.filter((r) => r.status === "retired").length;
console.log(
  `rules.lock.json: ${ids.length} rule ids (${ids.length - retired} active, ${retired} retired)`,
);
