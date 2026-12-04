import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  encrypt,
  LocalKeyWrapper,
  newDataKey,
  type KeyWrapper,
} from "@inkwise/core/crypto";
import { docToYDoc, yDocToDoc, type DocJson } from "@inkwise/core/doc";
import { uuidv7 } from "@inkwise/core/ids";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createDb, type Database, type Db } from "./repo/scope.ts";
import { migrationsFolder, migrationsUpTo } from "./testing/pglite.ts";

// Requirement 5.11: rows written while the database was at migration 0000 stay readable,
// with the same values, after every later migration, through db.forUser as inkwise_app.
// The fixture is inserted with raw SQL that names only 0000 columns and 0000 enum values;
// its ciphertext is built with the real codec AAD (user_id|table|column|row_id) and the
// real LocalKeyWrapper, so the fixture is what the app wrote then.

type Genre =
  | "script"
  | "blog"
  | "social_post"
  | "novel_chapter"
  | "short_story"
  | "technical"
  | "email";

interface DocFixture {
  id: string;
  title: string;
  intent: string | null;
  genre: Genre;
  platform: "x" | "linkedin" | "instagram" | null;
  bookId: string | null;
  position: number | null;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface RevFixture {
  id: string;
  documentId: string;
  number: number;
  kind: "auto" | "named" | "restore";
  origin: "writer" | "show_me" | "write_for_me" | "mixed";
  name: string | null;
  json: DocJson;
  state: Uint8Array;
  wordCount: number;
  createdAt: string;
}

interface UsageFixture {
  id: string;
  userId: string | null;
  route: string;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
  latencyMs: number;
  attempts: number;
  status:
    | "ok"
    | "invalid_output"
    | "blocked"
    | "provider_error"
    | "timeout"
    | "budget_exceeded";
  createdAt: string;
}

const paragraphs = (...texts: string[]): DocJson =>
  ({
    type: "doc",
    content: texts.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  }) as DocJson;

const state = (json: DocJson) => Y.encodeStateAsUpdate(docToYDoc(json));

const wrapper: KeyWrapper = new LocalKeyWrapper(newDataKey());
const heavy = {
  userId: uuidv7(),
  workspaceId: uuidv7(),
  dek: newDataKey(),
  email: "heavy@example.com",
};
const other = {
  userId: uuidv7(),
  workspaceId: uuidv7(),
  dek: newDataKey(),
  email: "other@example.com",
};

const seal = (
  owner: typeof heavy,
  table: string,
  column: string,
  rowId: string,
  value: string | Uint8Array,
) => encrypt(owner.dek, value, { userId: owner.userId, table, column, rowId });

const bookId = uuidv7();
const book = {
  id: bookId,
  title: "The Monsoon Ledger — बही खाता",
  genre: "novel_chapter" as const,
  createdAt: "2026-10-01T08:00:00.123Z",
  updatedAt: "2026-10-05T09:30:00.456Z",
};

const docs: DocFixture[] = [
  {
    id: uuidv7(),
    title: "Chapter 1: Rain",
    intent: "Open with the flood",
    genre: "novel_chapter",
    platform: null,
    bookId,
    position: 1,
    wordCount: 2400,
    createdAt: "2026-10-01T08:10:00.000Z",
    updatedAt: "2026-10-06T10:00:00.000Z",
    deletedAt: null,
  },
  {
    id: uuidv7(),
    title: "Why I left consulting",
    intent: null,
    genre: "social_post",
    platform: "linkedin",
    bookId: null,
    position: null,
    wordCount: 180,
    createdAt: "2026-10-02T11:00:00.000Z",
    updatedAt: "2026-10-07T12:00:00.789Z",
    deletedAt: null,
  },
  {
    id: uuidv7(),
    title: "Shorts script: chai economics",
    intent: "Explain margins in 60 seconds",
    genre: "script",
    platform: null,
    bookId: null,
    position: null,
    wordCount: 0,
    createdAt: "2026-10-03T07:00:00.000Z",
    updatedAt: "2026-10-04T07:00:00.000Z",
    deletedAt: null,
  },
  {
    id: uuidv7(),
    title: "Draft I deleted",
    intent: null,
    genre: "blog",
    platform: null,
    bookId: null,
    position: null,
    wordCount: 50,
    createdAt: "2026-09-01T07:00:00.000Z",
    updatedAt: "2026-09-02T07:00:00.000Z",
    deletedAt: "2026-09-03T07:00:00.000Z",
  },
];
const [chapter, post] = docs as [
  DocFixture,
  DocFixture,
  DocFixture,
  DocFixture,
];

const revisionOf = (
  documentId: string,
  number: number,
  kind: RevFixture["kind"],
  origin: RevFixture["origin"],
  name: string | null,
  json: DocJson,
  createdAt: string,
): RevFixture => ({
  id: uuidv7(),
  documentId,
  number,
  kind,
  origin,
  name,
  json,
  state: state(json),
  wordCount: 10 * number,
  createdAt,
});

const revisions: RevFixture[] = [
  revisionOf(
    chapter.id,
    1,
    "auto",
    "writer",
    null,
    paragraphs("It rained."),
    "2026-10-01T09:00:00.000Z",
  ),
  revisionOf(
    chapter.id,
    3,
    "named",
    "mixed",
    "Before the rewrite",
    paragraphs(
      "It rained for nine days.",
      "The ledger floated out of the shop.",
    ),
    "2026-10-06T10:00:00.000Z",
  ),
  revisionOf(
    chapter.id,
    2,
    "restore",
    "show_me",
    null,
    paragraphs("It rained for days."),
    "2026-10-03T09:00:00.000Z",
  ),
  revisionOf(
    post.id,
    1,
    "auto",
    "writer",
    null,
    paragraphs("I left consulting in March."),
    "2026-10-07T12:00:00.000Z",
  ),
];

const usageRow = (
  userId: string | null,
  createdAt: string,
  status: UsageFixture["status"],
  n: number,
): UsageFixture => ({
  id: uuidv7(),
  userId,
  route: n % 2 ? "grammar" : "style",
  model: n % 2 ? "gemini-4-neon" : "gemini-4-hydrogen",
  promptVersion: n % 2 ? "grammar/v1" : "style/v1",
  tokensIn: 100 + n,
  tokensCached: 70 + n,
  tokensOut: 20 + n,
  tokensThinking: n,
  costMicros: 4_000_000_000 + n, // above 2^31: bigint survives the upgrade
  latencyMs: 300 + n,
  attempts: 1 + (n % 3),
  status,
  createdAt,
});
const heavyUsage = [
  usageRow(heavy.userId, "2026-10-05T00:00:00.001Z", "ok", 1),
  usageRow(heavy.userId, "2026-10-06T00:00:00.002Z", "timeout", 2),
  usageRow(heavy.userId, "2026-10-07T00:00:00.003Z", "budget_exceeded", 3),
];
const systemUsage = usageRow(null, "2026-10-08T00:00:00.000Z", "ok", 4);
const otherDocId = uuidv7();

/** Inserts the fixture as the owner, naming only columns that exist at migration 0000. */
async function insertAt0000(client: PGlite) {
  for (const u of [heavy, other]) {
    const { wrapped, keyVersion } = await wrapper.wrap(u.dek, {
      userId: u.userId,
    });
    await client.query(
      `insert into "user" (id, user_id, email, name, signup_source, waitlisted, seeded, created_at)
       values ($1, $1, $2, 'Heavy Writer', 'allowlist', false, true, '2026-09-01T00:00:00Z')`,
      [u.userId, u.email],
    );
    await client.query(
      `insert into workspace (id, user_id, name) values ($1, $2, 'Personal')`,
      [u.workspaceId, u.userId],
    );
    await client.query(
      `insert into user_key (user_id, wrapped_dek, kek_version) values ($1, $2, $3)`,
      [u.userId, wrapped, keyVersion],
    );
  }
  await client.query(
    `insert into book (id, user_id, workspace_id, title_enc, genre, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
    [
      book.id,
      heavy.userId,
      heavy.workspaceId,
      seal(heavy, "book", "title_enc", book.id, book.title),
      book.genre,
      book.createdAt,
      book.updatedAt,
    ],
  );
  for (const d of docs)
    await client.query(
      `insert into document (id, user_id, workspace_id, book_id, position, genre, platform, title_enc, intent_enc,
         word_count, created_at, updated_at, deleted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz, $13::timestamptz)`,
      [
        d.id,
        heavy.userId,
        heavy.workspaceId,
        d.bookId,
        d.position,
        d.genre,
        d.platform,
        seal(heavy, "document", "title_enc", d.id, d.title),
        d.intent === null
          ? null
          : seal(heavy, "document", "intent_enc", d.id, d.intent),
        d.wordCount,
        d.createdAt,
        d.updatedAt,
        d.deletedAt,
      ],
    );
  for (const r of revisions)
    await client.query(
      `insert into revision (id, user_id, workspace_id, document_id, number, kind, origin, name_enc, state_enc,
         word_count, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)`,
      [
        r.id,
        heavy.userId,
        heavy.workspaceId,
        r.documentId,
        r.number,
        r.kind,
        r.origin,
        r.name === null
          ? null
          : seal(heavy, "revision", "name_enc", r.id, r.name),
        seal(heavy, "revision", "state_enc", r.id, r.state),
        r.wordCount,
        r.createdAt,
      ],
    );
  for (const e of [...heavyUsage, systemUsage])
    await client.query(
      `insert into usage_event (id, user_id, env, route, model, prompt_version, tokens_in, tokens_cached,
         tokens_out, tokens_thinking, cost_micros, latency_ms, attempts, status, created_at)
       values ($1, $2, 'staging', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::timestamptz)`,
      [
        e.id,
        e.userId,
        e.route,
        e.model,
        e.promptVersion,
        e.tokensIn,
        e.tokensCached,
        e.tokensOut,
        e.tokensThinking,
        e.costMicros,
        e.latencyMs,
        e.attempts,
        e.status,
        e.createdAt,
      ],
    );
  // Another user's document, so the reads below also prove they stay scoped after the upgrade.
  await client.query(
    `insert into document (id, user_id, workspace_id, genre, title_enc) values ($1, $2, $3, 'blog', $4)`,
    [
      otherDocId,
      other.userId,
      other.workspaceId,
      seal(other, "document", "title_enc", otherDocId, "Other's doc"),
    ],
  );
}

const summaryOf = (d: DocFixture) => ({
  id: d.id,
  title: d.title,
  genre: d.genre,
  platform: d.platform,
  bookId: d.bookId,
  position: d.position,
  wordCount: d.wordCount,
  createdAt: new Date(d.createdAt),
  updatedAt: new Date(d.updatedAt),
});

let client: PGlite;
let db: Db;
let appliedAt0000 = 0;
let appliedAfter = 0;
const journalLength = (
  JSON.parse(
    readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: unknown[] }
).entries.length;

const appliedCount = async () =>
  (
    await client.query<{ n: number }>(
      `select count(*)::int as n from drizzle.__drizzle_migrations`,
    )
  ).rows[0]?.n ?? 0;

beforeAll(async () => {
  client = new PGlite();
  // No schema import here (scope.test.ts allows schema tables only inside the repository);
  // the repositories use the query builder, which does not need the relational schema.
  const database = drizzle({ client });
  await migrate(database, { migrationsFolder: migrationsUpTo(1) });
  appliedAt0000 = await appliedCount();
  await insertAt0000(client);
  await migrate(database, { migrationsFolder });
  appliedAfter = await appliedCount();
  db = createDb(database as unknown as Database, { wrapper });
  await client.exec("set role inkwise_app");
}, 120_000);

afterAll(async () => {
  await client?.close();
});

describe("upgrading from migration 0000 keeps existing rows readable (Requirement 5.11)", () => {
  it("applied migration 0000 alone first, then every later migration", () => {
    expect(appliedAt0000).toBe(1);
    expect(appliedAfter).toBe(journalLength);
    expect(journalLength).toBeGreaterThanOrEqual(5);
  });

  it("documents.list returns every live document with its decrypted title, newest first", async () => {
    const page = await db.forUser(heavy.userId, (repo) =>
      repo.documents.list(),
    );
    const live = docs
      .filter((d) => d.deletedAt === null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(summaryOf);
    expect(page).toEqual({ items: live, nextCursor: null });
  });

  it("documents.get returns each document, including the deleted one, with the same values", async () => {
    for (const d of docs) {
      const got = await db.forUser(heavy.userId, (repo) =>
        repo.documents.get(d.id),
      );
      expect(got).toEqual({
        ...summaryOf(d),
        deletedAt: d.deletedAt === null ? null : new Date(d.deletedAt),
      });
    }
    expect(
      await db.forUser(heavy.userId, (repo) => repo.documents.get(otherDocId)),
    ).toBeNull();
    expect(
      (await db.forUser(other.userId, (repo) => repo.documents.get(otherDocId)))
        ?.title,
    ).toBe("Other's doc");
  });

  it("books.get returns the book with its decrypted title", async () => {
    expect(
      await db.forUser(heavy.userId, (repo) => repo.books.get(book.id)),
    ).toEqual({
      id: book.id,
      title: book.title,
      genre: book.genre,
      createdAt: new Date(book.createdAt),
      updatedAt: new Date(book.updatedAt),
    });
    expect(
      await db.forUser(other.userId, (repo) => repo.books.get(book.id)),
    ).toBeNull();
  });

  it("revisions.latest returns the highest-numbered revision with the same Yjs state bytes", async () => {
    for (const docId of [chapter.id, post.id]) {
      const expected = revisions
        .filter((r) => r.documentId === docId)
        .reduce((a, b) => (b.number > a.number ? b : a));
      const got = await db.forUser(heavy.userId, (repo) =>
        repo.revisions.latest(docId),
      );
      expect(got).not.toBeNull();
      const { state: gotState, ...rest } = got!;
      expect(rest).toEqual({
        id: expected.id,
        documentId: docId,
        number: expected.number,
        kind: expected.kind,
        origin: expected.origin,
        name: expected.name,
        wordCount: expected.wordCount,
        createdAt: new Date(expected.createdAt),
      });
      expect(Buffer.from(gotState).equals(Buffer.from(expected.state))).toBe(
        true,
      );
      // The bytes still decode to the same document.
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, gotState);
      expect(yDocToDoc(ydoc)).toEqual(expected.json);
    }
  });

  it("usage.list returns the user's events with the same values and provider_ms defaulted to null", async () => {
    const page = await db.forUser(heavy.userId, (repo) => repo.usage.list());
    const expected = [...heavyUsage]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ userId: _u, createdAt, ...e }) => ({
        ...e,
        env: "staging",
        providerMs: null,
        createdAt: new Date(createdAt),
      }));
    expect(page.nextCursor).toBeNull();
    expect(page.items).toEqual(expected);
  });

  it("new columns on existing rows got their defaults", async () => {
    await client.exec("reset role");
    try {
      const users = await client.query<{
        id: string;
        admitted_at: Date | null;
        seeded: boolean;
      }>(`select id, admitted_at, seeded from "user" order by email`);
      expect(users.rows).toEqual([
        { id: heavy.userId, admitted_at: null, seeded: true },
        { id: other.userId, admitted_at: null, seeded: true },
      ]);
      const usage = await client.query<{ n: number }>(
        `select count(*)::int as n from usage_event where provider_ms is null`,
      );
      expect(usage.rows[0]?.n).toBe(heavyUsage.length + 1);
    } finally {
      await client.exec("set role inkwise_app");
    }
  });
});
