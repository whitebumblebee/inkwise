import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { loadRubric, type Rubric } from "@inkwise/core/rubric";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  canonicalJson,
  migrateThenSync,
  ruleContentHash,
  syncRegistry,
} from "./registry-sync.ts";
import type { Database } from "./repo/scope.ts";
import { migrationsFolder, pgliteDb } from "./testing/pglite.ts";
import { testPg, type TestPg } from "./testing/pg.ts";

// Requirement 10.5 (design §6 "Registry_Sync"): every rule and genre pack version is
// written to the Global_Registry tables by the owner role, insert-only.
const rubricDir = resolve(import.meta.dirname, "../../../rubric");
const rubric = loadRubric(rubricDir);

interface RuleRow {
  id: string;
  rule_id: string;
  rubric_version: number;
  content_hash: string;
  body: unknown;
  retired: boolean;
  synced_at: Date | string;
}
interface PackRow {
  genre: string;
  version: number;
  content_hash: string;
  body: unknown;
}

describe("ruleContentHash", () => {
  it("is the sha256 of the canonical JSON, independent of key order", () => {
    const rule = rubric.rules.values().next().value!;
    const reordered = Object.fromEntries(
      Object.entries(rule).reverse(),
    ) as typeof rule;
    expect(canonicalJson(reordered)).toBe(canonicalJson(rule));
    expect(ruleContentHash(reordered)).toBe(ruleContentHash(rule));
    expect(ruleContentHash(rule)).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalJson({ b: [2, { d: 1, c: 0 }], a: "x" })).toBe(
      '{"a":"x","b":[2,{"c":0,"d":1}]}',
    );
  });

  it("changes when any field of the rule changes", () => {
    const rule = rubric.rules.values().next().value!;
    expect(
      ruleContentHash({ ...rule, lesson: `${rule.lesson} More.` }),
    ).not.toBe(ruleContentHash(rule));
    expect(ruleContentHash({ ...rule, retired: !rule.retired })).not.toBe(
      ruleContentHash(rule),
    );
  });
});

describe("syncRegistry", () => {
  let pg: TestPg;
  beforeEach(async () => {
    pg = await testPg();
  });
  afterEach(async () => {
    await pg.close();
  });

  const rules = async () =>
    (
      await pg.query<RuleRow>(
        `select * from rule order by rule_id, synced_at, id`,
      )
    ).rows;
  const packs = async () =>
    (await pg.query<PackRow>(`select * from genre_pack order by genre::text`))
      .rows;

  it("writes every rule and every genre pack from rubric/", async () => {
    expect(rubric.rules.size).toBeGreaterThanOrEqual(30);
    expect(rubric.genres.size).toBe(7);
    const result = await syncRegistry(pg.db, rubric);
    expect(result).toEqual({
      rulesInserted: rubric.rules.size,
      packsInserted: rubric.genres.size,
    });

    const ruleRows = await rules();
    expect(ruleRows.map((r) => r.rule_id).sort()).toEqual(
      [...rubric.rules.keys()].sort(),
    );
    for (const row of ruleRows) {
      const rule = rubric.rules.get(row.rule_id)!;
      expect(row.rubric_version).toBe(rubric.version);
      expect(row.content_hash).toBe(ruleContentHash(rule));
      expect(row.body).toEqual(rule);
      expect(row.retired).toBe(rule.retired);
    }

    const packRows = await packs();
    expect(packRows.map((p) => p.genre)).toEqual(
      [...rubric.genres.keys()].sort(),
    );
    for (const row of packRows) {
      const pack = rubric.genres.get(row.genre)!;
      expect(row.version).toBe(pack.version);
      expect(row.content_hash).toBe(rubric.packHash.get(row.genre));
      expect(row.body).toEqual(pack);
    }
  });

  it("a changed rule or pack adds a new row and keeps the old one unchanged", async () => {
    await syncRegistry(pg.db, rubric);
    const before = await rules();
    const packsBefore = await packs();
    const [ruleId, rule] = rubric.rules.entries().next().value!;
    const changed: Rubric = {
      ...rubric,
      rules: new Map([
        ...rubric.rules,
        [ruleId, { ...rule, lesson: `${rule.lesson} Again.` }],
      ]),
      packHash: new Map([...rubric.packHash, ["blog", "f".repeat(64)]]),
    };

    const result = await syncRegistry(pg.db, changed);
    expect(result).toEqual({ rulesInserted: 1, packsInserted: 1 });

    const after = await rules();
    expect(after).toHaveLength(before.length + 1);
    // Every earlier row is still there, byte for byte (same id, body and synced_at).
    for (const old of before) expect(after).toContainEqual(old);
    const versions = after.filter((r) => r.rule_id === ruleId);
    expect(versions.map((r) => r.content_hash).sort()).toEqual(
      [
        ruleContentHash(rule),
        ruleContentHash(changed.rules.get(ruleId)!),
      ].sort(),
    );
    const blog = (
      await pg.query<PackRow>(`select * from genre_pack where genre = 'blog'`)
    ).rows;
    expect(blog.map((p) => p.content_hash).sort()).toEqual(
      [rubric.packHash.get("blog")!, "f".repeat(64)].sort(),
    );
    expect((await packs()).length).toBe(packsBefore.length + 1);
  });

  it("is refused for inkwise_app, which may only read the registry", async () => {
    await pg.exec("set role inkwise_app");
    try {
      // Drizzle wraps the driver error ("Failed query: ..."); Postgres's reason is the cause.
      const error = await syncRegistry(pg.db, rubric).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).cause)).toMatch(
        /permission denied for table rule/,
      );
    } finally {
      await pg.exec("reset role");
    }
    expect(await rules()).toEqual([]);
    expect(await packs()).toEqual([]);
  });
});

describe("migrateThenSync (what migrate.ts runs)", () => {
  it("applies the migrations, then syncs the registry into the new tables", async () => {
    const client = new PGlite();
    try {
      const db = pgliteDb(client) as unknown as Database;
      const steps: string[] = [];
      const result = await migrateThenSync(db, rubric, async () => {
        steps.push("migrate");
        await migrate(pgliteDb(client), { migrationsFolder });
      });
      // The registry tables exist only after the migrations, so the sync ran second.
      expect(steps).toEqual(["migrate"]);
      expect(result.rulesInserted).toBe(rubric.rules.size);
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from rule`,
      );
      expect(rows[0]!.n).toBe(rubric.rules.size);
    } finally {
      await client.close();
    }
  });

  it("does not sync when the migrations fail, and reports the migration error", async () => {
    const client = new PGlite();
    try {
      const db = pgliteDb(client) as unknown as Database;
      await expect(
        migrateThenSync(db, rubric, async () => {
          throw new Error("migration 0005 failed");
        }),
      ).rejects.toThrow("migration 0005 failed");
      const { rows } = await client.query<{ t: string | null }>(
        `select to_regclass('public.rule')::text as t`,
      );
      expect(rows[0]!.t).toBeNull();
    } finally {
      await client.close();
    }
  });
});
