import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { asc, count, eq, isNotNull, sql, sum } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  decryptText,
  LocalKeyWrapper,
  newDataKey,
  quoteHash,
} from "@inkwise/core/crypto";
import { validateDocJson, wordCount, yDocToDoc } from "@inkwise/core/doc";
import { createCodec } from "../repo/codec.ts";
import {
  document,
  revision,
  skillState,
  suggestion,
  usageEvent,
  user,
  userKey,
  writerProfile,
} from "../schema/index.ts";
import { userDataTables } from "../schema/registry.ts";
import { buildHeavyUser, HEAVY, SEED_GENRES } from "./heavy.ts";
import { insertSeedRows, seedHeavy, seedRules } from "./run.ts";

// Real Postgres in-process (PGlite), with the real migrations applied.
const client = new PGlite();
const db = drizzle({ client });
const wrapper = new LocalKeyWrapper(newDataKey());
// Active rule ids from the current rubric (Requirement 17.2): never hard-coded here.
const rules = seedRules();
const ruleCount = Math.min(10, rules.length);

async function heavyUser() {
  const [u] = await db.select().from(user).where(eq(user.email, HEAVY.email));
  const [k] = await db.select().from(userKey).where(eq(userKey.userId, u!.id));
  const dek = await wrapper.unwrap(k!.wrappedDek, k!.kekVersion, {
    userId: u!.id,
  });
  return { u: u!, dek };
}

/** Every row of every User_Data_Table that belongs to `userId`, in a stable order. */
async function rowsOf(userId: string) {
  const out: Record<string, unknown[]> = {};
  for (const table of userDataTables()) {
    const { name } = getTableConfig(table);
    const t = table as PgTable & { userId: never; id?: never };
    const rows = await db
      .select()
      .from(table)
      .where(eq(t.userId, userId))
      .orderBy(asc(sql`1`));
    out[name] = rows.map((r) => JSON.stringify(r)).sort();
  }
  return out;
}

beforeAll(async () => {
  await migrate(db, {
    migrationsFolder: resolve(import.meta.dirname, "../../drizzle"),
  });
}, 60_000);

describe("heavy user seed (brief 01)", () => {
  it("creates 300 documents, a 60,000-word book and 3 months of history", async () => {
    const counts = await seedHeavy(db as never, wrapper, HEAVY, rules);
    expect(counts.documents).toBe(300);
    expect(counts.bookWords).toBe(60_000);
    const [docs] = await db.select({ n: count() }).from(document);
    expect(docs?.n).toBe(300);
    const [bookWords] = await db
      .select({ w: sum(document.wordCount) })
      .from(document)
      .where(isNotNull(document.bookId));
    expect(Number(bookWords?.w)).toBe(60_000);
    const [{ first, last }] = (
      await client.query<{ first: Date; last: Date }>(
        "select min(created_at) as first, max(created_at) as last from usage_event",
      )
    ).rows as [{ first: Date; last: Date }];
    expect(
      (last.getTime() - first.getTime()) / 86_400_000,
    ).toBeGreaterThanOrEqual(88);
  }, 120_000);

  it("seeds suggestions in every status, 3 profile versions and skill states across 3 genres (17.2, 17.6)", async () => {
    const { u } = await heavyUser();
    expect(u.seeded).toBe(true);

    const byStatus = await db
      .select({ status: suggestion.status, n: count() })
      .from(suggestion)
      .where(eq(suggestion.userId, u.id))
      .groupBy(suggestion.status);
    expect(Object.fromEntries(byStatus.map((r) => [r.status, r.n]))).toEqual({
      open: 20,
      accepted: 20,
      edited: 20,
      rejected: 20,
      fixed_self: 20,
      stale: 20,
    });

    const versions = await db
      .select({ v: writerProfile.version })
      .from(writerProfile)
      .where(eq(writerProfile.userId, u.id))
      .orderBy(asc(writerProfile.version));
    expect(versions.map((r) => r.v)).toEqual([1, 2, 3]);

    const skills = await db
      .select({ ruleId: skillState.ruleId, genre: skillState.genre })
      .from(skillState)
      .where(eq(skillState.userId, u.id));
    expect(new Set(skills.map((s) => s.genre))).toEqual(new Set(SEED_GENRES));
    expect(new Set(skills.map((s) => s.ruleId))).toEqual(
      new Set(rules.slice(0, ruleCount).map((r) => r.id)),
    );
    expect(skills).toHaveLength(ruleCount * SEED_GENRES.length);
    // Suggestions name active rubric rules only.
    const ids = new Set(rules.map((r) => r.id));
    const sRules = await db
      .selectDistinct({ ruleId: suggestion.ruleId })
      .from(suggestion);
    for (const { ruleId } of sRules) expect(ids.has(ruleId)).toBe(true);
  });

  it("is repeatable: seeding twice leaves one heavy user and the same counts (17.4)", async () => {
    const before = await seedHeavy(db as never, wrapper, HEAVY, rules);
    const after = await seedHeavy(db as never, wrapper, HEAVY, rules);
    expect(after).toEqual(before);
    const [u] = await db.select({ n: count() }).from(user);
    expect(u?.n).toBe(1);
    const [docs] = await db.select({ n: count() }).from(document);
    expect(docs?.n).toBe(300);
    const tally = async (t: PgTable) =>
      (await db.select({ n: count() }).from(t))[0]?.n;
    expect(await tally(suggestion)).toBe(120);
    expect(await tally(writerProfile)).toBe(3);
    expect(await tally(skillState)).toBe(ruleCount * SEED_GENRES.length);
    expect(await tally(revision)).toBe(after.revisions);
    expect(await tally(usageEvent)).toBe(90 * 20);
  }, 180_000);

  it("stores text only as ciphertext that decrypts with the user's wrapped key", async () => {
    const { u, dek } = await heavyUser();
    const [k] = await db.select().from(userKey).where(eq(userKey.userId, u.id));
    expect(k!.kekVersion).toBe(1);
    const [d] = await db
      .select()
      .from(document)
      .where(isNotNull(document.bookId))
      .limit(1);
    expect(d!.titleEnc.includes(Buffer.from("Chapter"))).toBe(false);
    expect(
      decryptText(dek, d!.titleEnc, {
        userId: u.id,
        table: "document",
        column: "title_enc",
        rowId: d!.id,
      }),
    ).toMatch(/^Chapter \d+$/);
    const [ue] = await db.select({ n: count() }).from(usageEvent);
    expect(ue?.n).toBe(90 * 20);

    // Every Writer_Text field of the new tables opens through the codec (17.3).
    const codec = createCodec(dek, u.id);
    for (const s of await db
      .select()
      .from(suggestion)
      .where(eq(suggestion.userId, u.id))) {
      const quote = codec.open("suggestion", "quote_enc", s.id, s.quoteEnc);
      expect(s.quoteEnc.includes(Buffer.from(quote))).toBe(false);
      expect(s.quoteHash).toBe(quoteHash(dek, quote));
      expect(
        codec.open("suggestion", "what_is_wrong_enc", s.id, s.whatIsWrongEnc),
      ).not.toBe("");
      expect(
        codec.open("suggestion", "pointer_enc", s.id, s.pointerEnc),
      ).not.toBe("");
      if (s.rewriteEnc)
        codec.open("suggestion", "rewrite_enc", s.id, s.rewriteEnc);
      if (s.evidenceEnc)
        codec.open("suggestion", "evidence_enc", s.id, s.evidenceEnc);
      expect(s.rejectReason !== null).toBe(s.status === "rejected");
    }
    for (const p of await db
      .select()
      .from(writerProfile)
      .where(eq(writerProfile.userId, u.id))) {
      const traits = JSON.parse(
        codec.open("writer_profile", "traits_enc", p.id, p.traitsEnc),
      ) as unknown;
      expect(Array.isArray(traits)).toBe(true);
      expect(
        codec.open("writer_profile", "summary_enc", p.id, p.summaryEnc!),
      ).not.toBe("");
    }
  });

  it("builds every revision state with the Doc_Schema, and every anchor points at its quote (12.7)", async () => {
    const { u, dek } = await heavyUser();
    const codec = createCodec(dek, u.id);
    const revs = await db
      .select()
      .from(revision)
      .where(eq(revision.userId, u.id));
    expect(revs.length).toBeGreaterThan(300);
    const ydocs = new Map<string, Y.Doc>();
    for (const r of revs) {
      const ydoc = new Y.Doc();
      Y.applyUpdate(
        ydoc,
        codec.openBytes("revision", "state_enc", r.id, r.stateEnc),
      );
      const json = yDocToDoc(ydoc);
      const valid = validateDocJson(json);
      expect(valid.ok, `revision ${r.id}`).toBe(true);
      expect(wordCount(json)).toBe(r.wordCount);
      ydocs.set(r.id, ydoc);
    }
    for (const s of await db
      .select()
      .from(suggestion)
      .where(eq(suggestion.userId, u.id))) {
      const ydoc = ydocs.get(s.revisionId)!;
      const abs = (b64: string) =>
        Y.createAbsolutePositionFromRelativePosition(
          Y.decodeRelativePosition(Buffer.from(b64, "base64")),
          ydoc,
        )!;
      const from = abs(s.anchorFrom);
      const to = abs(s.anchorTo);
      expect(from.type).toBe(to.type);
      const text = (from.type as Y.XmlText).toString();
      expect(text.slice(from.index, to.index)).toBe(
        codec.open("suggestion", "quote_enc", s.id, s.quoteEnc),
      );
    }
  }, 120_000);

  it("changes no other user's rows (17.4)", async () => {
    const small = {
      ...HEAVY,
      email: "other@inkwise.test",
      documents: 4,
      bookChapters: 2,
      bookWords: 400,
      days: 2,
    };
    const other = await buildHeavyUser(wrapper, small, Date.now(), rules);
    await db.transaction((tx) => insertSeedRows(tx as never, other));
    const otherId = other.user[0]!.id!;
    const before = await rowsOf(otherId);
    expect(before.suggestion!.length).toBeGreaterThan(0);
    expect(before.skill_state!.length).toBeGreaterThan(0);

    await seedHeavy(db as never, wrapper, HEAVY, rules);

    expect(await rowsOf(otherId)).toEqual(before);
    const [n] = await db
      .select({ n: count() })
      .from(user)
      .where(eq(user.email, HEAVY.email));
    expect(n?.n).toBe(1);
  }, 120_000);
});
