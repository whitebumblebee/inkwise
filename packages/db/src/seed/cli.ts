import { runSeed } from "./command.ts";
/**
 * `pnpm seed [--profile heavy]` against `DATABASE_URL_MIGRATE` (the owner role). Production
 * is always refused (seed/guard.ts); there is no override. Data keys are wrapped with Cloud
 * KMS when `KMS_KEY_NAME` is set, otherwise with `LOCAL_KEK_BASE64` (local only).
 */
process.exitCode = await runSeed(process.env, process.argv, {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});
