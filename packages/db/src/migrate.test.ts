import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Design §1: migrations use the owner URL (DATABASE_URL_MIGRATE) and never fall back to
// the app-role DATABASE_URL.
const script = resolve(import.meta.dirname, "migrate.ts");

function run(env: Record<string, string>) {
  return spawnSync(process.execPath, ["--import", "tsx", script], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

describe("migrate.ts", () => {
  it("exits 1 with 'DATABASE_URL_MIGRATE is not set' when nothing is set", () => {
    const r = run({});
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe("DATABASE_URL_MIGRATE is not set");
  });

  it("does not fall back to DATABASE_URL", () => {
    const r = run({ DATABASE_URL: "postgres://inkwise_app@127.0.0.1:1/inkwise" });
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe("DATABASE_URL_MIGRATE is not set");
  });
});
