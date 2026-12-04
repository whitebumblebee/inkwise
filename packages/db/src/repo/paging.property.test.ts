import type { PGlite } from "@electric-sql/pglite";
import { encrypt, LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { decodeCursor, encodeCursor, type CursorKey } from "./cursor.ts";
import { PAGE_MAX } from "./documents.ts";
import { createDb, type Database, type Db } from "./scope.ts";

// Feature: 01-foundation, Property 11: Paging returns every row once in a stable order
// **Validates: Requirements 6.10, 8.5**
//
// One migrated PGlite is reused; each run deletes the user's documents (as the owner) and
// inserts a fresh set. Paging runs as `inkwise_app` (SET ROLE), so RLS applies. The
// expected order is computed in JS from the generated rows, not by the database.

const PROPERTY =
  "Feature: 01-foundation, Property 11: Paging returns every row once in a stable order";

let client: PGlite;
let db: Db;
let owner: FixtureUser;
let other: FixtureUser;
const wrapper = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  db = createDb(m.db as unknown as Database, { wrapper });
  owner = await insertUser(client, wrapper, "pager@example.com");
  other = await insertUser(client, wrapper, "other@example.com");
}, 120_000);

afterAll(async () => {
  await client?.close();
});

interface GenRow {
  id: string;
  /** `2026-11-01T00:00:SS.ffffffZ`: fixed width, so string order is time order. */
  at: string;
  deleted: boolean;
}

const at = (second: number, micro: number) =>
  `2026-11-01T00:00:${String(second).padStart(2, "0")}.${String(micro).padStart(6, "0")}Z`;

/** Replaces `who`'s documents with `rows` in one statement (as the owner, so RLS is bypassed). */
async function resetDocuments(who: FixtureUser, rows: GenRow[]): Promise<void> {
  await client.query(`delete from document where user_id = $1`, [who.userId]);
  if (rows.length === 0) return;
  const params: unknown[] = [who.userId, who.workspaceId];
  const values = rows.map((r, i) => {
    const titleEnc = encrypt(who.dek, `Doc ${i}`, {
      userId: who.userId,
      table: "document",
      column: "title_enc",
      rowId: r.id,
    });
    const p = params.length;
    params.push(r.id, titleEnc, r.at, r.deleted ? r.at : null);
    return `($${p + 1}, $1, $2, 'blog', $${p + 2}, 10, $${p + 3}::timestamptz, $${p + 4}::timestamptz)`;
  });
  await client.query(
    `insert into document (id, user_id, workspace_id, genre, title_enc, word_count, updated_at, deleted_at)
     values ${values.join(", ")}`,
    params,
  );
}

/** Pages to the end as inkwise_app. Stops after `maxPages` so a broken cursor fails instead of looping. */
async function pageAll(limit: number | undefined, maxPages: number) {
  const pages: { ids: string[]; nextCursor: string | null }[] = [];
  await client.exec("set role inkwise_app");
  try {
    let cursor: string | null = null;
    for (let i = 0; i < maxPages; i++) {
      const page = await db.forUser(owner.userId, (repo) =>
        repo.documents.list({ cursor, limit }),
      );
      pages.push({
        ids: page.items.map((d) => d.id),
        nextCursor: page.nextCursor,
      });
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return pages;
  } finally {
    await client.exec("reset role");
  }
}

async function firstPageWith(
  cursor: string,
  limit: number | undefined,
): Promise<string[]> {
  await client.exec("set role inkwise_app");
  try {
    const page = await db.forUser(owner.userId, (repo) =>
      repo.documents.list({ cursor, limit }),
    );
    return page.items.map((d) => d.id);
  } finally {
    await client.exec("reset role");
  }
}

// Counts straddling page boundaries, plus anything up to three pages and a bit.
const countArb = fc.oneof(
  fc.constantFrom(0, 1, 49, 50, 51, 99, 100, 101, 150, 151),
  fc.nat({ max: 160 }),
);

// Few distinct seconds and microseconds: many rows share an updated_at, and neighbours
// differ only by one microsecond (finer than a JS Date).
const timeArb = fc.oneof(
  fc.constant(at(0, 0)),
  fc
    .record({ s: fc.nat({ max: 3 }), us: fc.nat({ max: 3 }) })
    .map(({ s, us }) => at(s, us)),
  fc
    .record({ s: fc.nat({ max: 59 }), us: fc.nat({ max: 999_999 }) })
    .map(({ s, us }) => at(s, us)),
);

const rowsArb = countArb.chain((n) =>
  fc
    .tuple(
      fc.uniqueArray(fc.uuid(), { minLength: n, maxLength: n }),
      fc.array(timeArb, { minLength: n, maxLength: n }),
      // Roughly one row in ten is soft-deleted.
      fc.array(fc.nat({ max: 9 }), { minLength: n, maxLength: n }),
    )
    .map(([ids, ats, dice]) =>
      ids.map((id, i): GenRow => ({ id, at: ats[i]!, deleted: dice[i] === 0 })),
    ),
);

// Valid keys: years 1970-9999 with microseconds, any UUID (either case).
const keyArb: fc.Arbitrary<CursorKey> = fc
  .record({
    date: fc.date({
      min: new Date("1970-01-01T00:00:00Z"),
      max: new Date("9999-12-31T23:59:59Z"),
      noInvalidDate: true,
    }),
    us: fc.nat({ max: 999 }),
    id: fc.uuid(),
    upper: fc.boolean(),
  })
  .map(({ date, us, id, upper }) => ({
    at: date.toISOString().replace(/Z$/, `${String(us).padStart(3, "0")}Z`),
    id: upper ? id.toUpperCase() : id,
  }));

const VALID_ID = "0192f0c0-0000-7000-8000-000000000000";
const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

// Anything that is not a valid key: random text, random base64, arbitrary JSON, and near misses.
const garbageArb: fc.Arbitrary<string> = fc.oneof(
  fc.string(),
  fc.base64String(),
  fc
    .jsonValue()
    .filter(
      (v) =>
        !(
          Array.isArray(v) &&
          v.length === 2 &&
          v.every((x) => typeof x === "string")
        ),
    )
    .map(b64),
  fc.tuple(fc.string(), fc.string()).map(b64),
  fc
    .constantFrom(
      "2026-11-01T00:00:00.000Z", // millisecond precision
      "2026-11-01T00:00:00.000000", // no Z
      "2026-11-01 00:00:00.000000Z",
      "2026-13-01T00:00:00.000000Z",
      "2026-02-30T00:00:00.000000Z",
      "2026-11-01T24:00:00.000000Z",
      "2026-11-01T00:60:00.000000Z",
    )
    .map((a) => b64([a, VALID_ID])),
  fc
    .string()
    .map((id) => b64(["2026-11-01T00:00:00.000000Z", id]))
    .filter((c) => decodeCursor(c) === null),
  fc.constant(b64(["2026-11-01T00:00:00.000000Z", VALID_ID, "extra"])),
);

describe(PROPERTY, () => {
  it("decodeCursor(encodeCursor(x)) equals x for every valid key", () => {
    fc.assert(
      fc.property(keyArb, (key) => {
        expect(decodeCursor(encodeCursor(key))).toEqual(key);
      }),
      { numRuns: 500 },
    );
  });

  it("garbage cursors decode to null", () => {
    fc.assert(
      fc.property(garbageArb, (cursor) => {
        expect(decodeCursor(cursor)).toBeNull();
      }),
      { numRuns: 500 },
    );
  });

  it("paging to the end returns every live document once, in (updated_at desc, id desc) order, no page above 50", async () => {
    // Another user's documents sit in the same table and must never appear.
    await resetDocuments(other, [
      {
        id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
        at: at(0, 0),
        deleted: false,
      },
      {
        id: "00000000-0000-4000-8000-000000000000",
        at: at(59, 999_999),
        deleted: false,
      },
    ]);
    await fc.assert(
      fc.asyncProperty(
        rowsArb,
        fc.option(fc.integer({ min: -5, max: 120 }), { nil: undefined }),
        garbageArb,
        async (rows, limit, garbage) => {
          await resetDocuments(owner, rows);
          const size =
            limit === undefined
              ? PAGE_MAX
              : Math.min(Math.max(limit, 1), PAGE_MAX);

          const live = rows.filter((r) => !r.deleted);
          const expected = [...live]
            .sort((x, y) =>
              x.at === y.at ? (x.id < y.id ? 1 : -1) : x.at < y.at ? 1 : -1,
            )
            .map((r) => r.id);
          const byId = new Map(live.map((r) => [r.id, r]));

          const pages = await pageAll(limit, Math.ceil(live.length / size) + 2);
          const seen = pages.flatMap((p) => p.ids);

          // Exactly once, in non-increasing (updated_at, id) order.
          expect(seen).toEqual(expected);
          expect(new Set(seen).size).toBe(seen.length);
          // It reached the end, every page is within the limit, and only the last is short.
          expect(pages.at(-1)?.nextCursor).toBeNull();
          pages.forEach((p, i) => {
            expect(p.ids.length).toBeLessThanOrEqual(PAGE_MAX);
            if (i < pages.length - 1) expect(p.ids.length).toBe(size);
          });
          // Each cursor carries the last row's exact key and round-trips.
          for (const p of pages) {
            if (!p.nextCursor) continue;
            const key = decodeCursor(p.nextCursor);
            const last = byId.get(p.ids.at(-1)!)!;
            expect(key).toEqual({ at: last.at, id: last.id });
            expect(encodeCursor(key!)).toBe(p.nextCursor);
          }
          // A garbage cursor means the first page.
          expect(await firstPageWith(garbage, limit)).toEqual(
            expected.slice(0, size),
          );
        },
      ),
      { numRuns: 100 },
    );
  }, 300_000);
});
