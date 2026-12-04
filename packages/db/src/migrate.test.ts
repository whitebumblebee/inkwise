import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
    const r = run({
      DATABASE_URL: "postgres://inkwise_app@127.0.0.1:1/inkwise",
    });
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe("DATABASE_URL_MIGRATE is not set");
  });

  // Task 6.7: migrate.ts loads the rubric before it touches the database, then runs the
  // migrations and Registry_Sync through migrateThenSync (tested in registry-sync.test.ts).
  it("fails on an unreadable RUBRIC_DIR before connecting to the database", () => {
    const r = run({
      DATABASE_URL_MIGRATE: "postgres://owner@127.0.0.1:1/inkwise",
      RUBRIC_DIR: resolve(import.meta.dirname, "does-not-exist"),
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("does-not-exist/rules.yaml");
    expect(r.stderr).not.toContain("ECONNREFUSED");
  });

  it("runs Registry_Sync after the migrations", () => {
    const src = readFileSync(script, "utf8");
    expect(src).toMatch(
      /import \{[^}]*\bmigrateThenSync\b[^}]*\} from "\.\/registry-sync\.ts"/,
    );
    expect(src).toMatch(
      /await migrateThenSync\(\s*db as unknown as Database,\s*rubric,\s*async \(\) => \{\s*await migrate\(db,/,
    );
  });
});
