import { DecryptError, KmsKeyWrapper, LocalKeyWrapper, newDataKey, type KeyWrapper } from "@inkwise/core/crypto";
import { FakeKms } from "@inkwise/core/crypto/fake-kms";
import { uuidv7 } from "@inkwise/core/ids";
import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { document, userKey } from "../schema/index.ts";
import { insertUser, type FixtureUser } from "../testing/fixtures.ts";
import { testPg, type TestPg } from "../testing/pg.ts";
import { createCodec } from "./codec.ts";
import { withKeySource } from "./keys.ts";
import { createDb, type Db } from "./scope.ts";

// Feature: 01-foundation, Property 9: Writer_Text survives a write-then-read round trip
// **Validates: Requirements 7.2, 7.3, 7.4, 7.5**
//
// Write path: `documents` has no write method yet (spec 02 adds create/rename), so the test
// writes the way a repository write will: in a transaction as `inkwise_app` with
// `app.user_id` set, the user's data key unwrapped through the KeySource and the Key_Wrapper
// under test, and the title sealed by the field codec. The read path is the real
// `db.forUser(...).documents.get`, also as `inkwise_app`. Runs on PGlite by default, or on a
// throwaway database on DATABASE_URL_TEST.

const PROPERTY = "Feature: 01-foundation, Property 9: Writer_Text survives a write-then-read round trip";
const KMS_KEY = "projects/p/locations/asia-southeast1/keyRings/inkwise/cryptoKeys/test-dek-wrap";
const RUNS = 100;

/** Every message a DecryptError can carry (index.ts): fixed text, never data. */
const DECRYPT_MESSAGES = [
  "Could not decrypt: unknown format",
  "Could not decrypt: authentication failed (wrong key, row or tampered data)",
];

/** Arbitrary Writer_Text: any code points, graphemes, emoji, RTL, empty, and long titles. */
const writerText = fc.oneof(
  fc.string({ unit: "binary", maxLength: 200 }),
  fc.string({ unit: "grapheme", maxLength: 200 }),
  fc.constantFrom(
    "",
    "✍️ My draft 👩🏽‍💻🇮🇳",
    "مسودتي الأولى",
    "טיוטה ראשונה",
    "Mixed مختلط עברית and English",
    "\u202Eevil\u202C \u200D\u200B\uFEFF",
    "nul\u0000byte",
    "हिंदी में शीर्षक",
  ),
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 20 }).map((s) => s.repeat(500)),
);

const wrappers: [string, () => KeyWrapper][] = [
  ["LocalKeyWrapper", () => new LocalKeyWrapper(newDataKey())],
  ["KmsKeyWrapper over the fake KMS client", () => new KmsKeyWrapper(KMS_KEY, new FakeKms())],
];

describe.each(wrappers)(`${PROPERTY} (%s)`, (_name, makeWrapper) => {
  let pg: TestPg;
  let wrapper: KeyWrapper;
  let db: Db;
  let a: FixtureUser;
  let b: FixtureUser;

  beforeAll(async () => {
    pg = await testPg();
    wrapper = makeWrapper();
    db = createDb(pg.db, { wrapper });
    a = await insertUser(pg, wrapper, "a@example.com");
    b = await insertUser(pg, wrapper, "b@example.com");
    await pg.exec("set role inkwise_app");
  }, 120_000);

  afterAll(async () => {
    await pg?.close();
  });

  /** Writes a document as `inkwise_app`, sealing title and intent with the owner's codec. */
  async function writeDocument(owner: FixtureUser, title: string, intent: string): Promise<string> {
    const id = uuidv7();
    await withKeySource(wrapper, (keys) =>
      pg.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${owner.userId}, true)`);
        const dek = await keys.dataKey(owner.userId, async () => {
          const [row] = await tx
            .select({ wrapped: userKey.wrappedDek, keyVersion: userKey.kekVersion })
            .from(userKey)
            .where(eq(userKey.userId, owner.userId));
          return row ?? null;
        });
        const codec = createCodec(dek, owner.userId);
        await tx.insert(document).values({
          id,
          userId: owner.userId,
          workspaceId: owner.workspaceId,
          genre: "blog",
          titleEnc: codec.seal("document", "title_enc", id, title),
          intentEnc: codec.seal("document", "intent_enc", id, intent),
        });
      }),
    );
    return id;
  }

  /** The attacker's move: copy a stored ciphertext into another row or column, as the owner role. */
  async function copyCiphertext(from: { id: string; column: "title_enc" | "intent_enc" }, toId: string) {
    await pg.exec("reset role");
    try {
      await pg.query(
        `update document set title_enc = (select ${from.column} from document where id = $1) where id = $2`,
        [from.id, toId],
      );
    } finally {
      await pg.exec("set role inkwise_app");
    }
  }

  async function storedTitle(id: string): Promise<Buffer> {
    await pg.exec("reset role");
    try {
      const { rows } = await pg.query<{ title_enc: Uint8Array }>(`select title_enc from document where id = $1`, [id]);
      return Buffer.from(rows[0]!.title_enc);
    } finally {
      await pg.exec("set role inkwise_app");
    }
  }

  async function readError(owner: FixtureUser, id: string, title: string, ciphertext: Buffer) {
    const error = await db.forUser(owner.userId, (repo) => repo.documents.get(id)).then(
      (doc) => new Error(`expected a DecryptError, read ${JSON.stringify(doc?.title)}`),
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DecryptError);
    const message = (error as Error).message;
    expect(DECRYPT_MESSAGES).toContain(message);
    expect(message).not.toContain(ciphertext.toString("hex"));
    expect(message).not.toContain(ciphertext.toString("base64"));
    // Every message is fixed text; a title long enough to be distinctive must not appear.
    if (title.length >= 8) expect(message).not.toContain(title);
  }

  it(
    "reads back every title it wrote, and refuses a ciphertext moved to another row, column or user",
    async () => {
      await fc.assert(
        fc.asyncProperty(writerText, writerText, async (title, intent) => {
          // Round trip (7.2, 7.3, 7.4).
          const id = await writeDocument(a, title, intent);
          const read = await db.forUser(a.userId, (repo) => repo.documents.get(id));
          expect(read?.title).toBe(title);

          const ciphertext = await storedTitle(id);
          if (Buffer.byteLength(title) >= 8) expect(ciphertext.includes(Buffer.from(title))).toBe(false);

          // Another row of the same user (7.5).
          const otherRow = await writeDocument(a, "other row", "other intent");
          await copyCiphertext({ id, column: "title_enc" }, otherRow);
          await readError(a, otherRow, title, ciphertext);

          // Another column of the same row: intent_enc's ciphertext placed in title_enc (7.5).
          const columnRow = await writeDocument(a, "column row", intent);
          const intentCiphertext = await (async () => {
            await pg.exec("reset role");
            try {
              const { rows } = await pg.query<{ intent_enc: Uint8Array }>(
                `select intent_enc from document where id = $1`,
                [columnRow],
              );
              return Buffer.from(rows[0]!.intent_enc);
            } finally {
              await pg.exec("set role inkwise_app");
            }
          })();
          await copyCiphertext({ id: columnRow, column: "intent_enc" }, columnRow);
          await readError(a, columnRow, intent, intentCiphertext);

          // Another user's row (7.5).
          const bRow = await writeDocument(b, "b row", "b intent");
          await copyCiphertext({ id, column: "title_enc" }, bRow);
          await readError(b, bRow, title, ciphertext);

          // The original row still reads back after the copies.
          const again = await db.forUser(a.userId, (repo) => repo.documents.get(id));
          expect(again?.title).toBe(title);
        }),
        { numRuns: RUNS },
      );
    },
    600_000,
  );
});
