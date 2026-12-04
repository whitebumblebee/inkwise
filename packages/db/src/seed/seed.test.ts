import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { count, eq, isNotNull, sum } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { decryptText, LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import {
  document,
  revision,
  usageEvent,
  user,
  userKey,
} from "../schema/index.ts";
import { seedHeavy } from "./run.ts";

// Real Postgres in-process (PGlite), with the real migrations applied.
const client = new PGlite();
const db = drizzle({ client });
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  await migrate(db, {
    migrationsFolder: resolve(import.meta.dirname, "../../drizzle"),
  });
}, 60_000);

describe("heavy user seed (brief 01)", () => {
  it("creates 300 documents, a 60,000-word book and 3 months of history", async () => {
    const counts = await seedHeavy(db as never, wrapper);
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
  }, 60_000);

  it("is repeatable: seeding twice leaves one heavy user, not two", async () => {
    await seedHeavy(db as never, wrapper);
    const [u] = await db.select({ n: count() }).from(user);
    expect(u?.n).toBe(1);
    const [docs] = await db.select({ n: count() }).from(document);
    expect(docs?.n).toBe(300);
  }, 60_000);

  it("stores text only as ciphertext that decrypts with the user's wrapped key", async () => {
    const [u] = await db.select().from(user).limit(1);
    const [k] = await db
      .select()
      .from(userKey)
      .where(eq(userKey.userId, u!.id));
    expect(k!.kekVersion).toBe(1);
    const dek = await wrapper.unwrap(k!.wrappedDek, k!.kekVersion, {
      userId: u!.id,
    });
    const [d] = await db
      .select()
      .from(document)
      .where(isNotNull(document.bookId))
      .limit(1);
    expect(d!.titleEnc.includes(Buffer.from("Chapter"))).toBe(false);
    expect(
      decryptText(dek, d!.titleEnc, {
        userId: u!.id,
        table: "document",
        column: "title_enc",
        rowId: d!.id,
      }),
    ).toMatch(/^Chapter \d+$/);
    const [r] = await db.select().from(revision).limit(1);
    expect(r!.stateEnc.length).toBeGreaterThan(30);
    const [ue] = await db.select({ n: count() }).from(usageEvent);
    expect(ue?.n).toBe(90 * 20);
  });
});
