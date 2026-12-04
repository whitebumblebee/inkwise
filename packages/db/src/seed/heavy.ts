import { encrypt, newDataKey, type KeyWrapper } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import {
  book,
  document,
  revision,
  usageEvent,
  user,
  userKey,
  workspace,
} from "../schema/index.ts";

/**
 * The heavy user from brief 01: 300 documents, a 60,000-word book and 3 months of history.
 * Used for performance checks (library, opening a 10,000-word document, history pages).
 * Generated deterministically from a seed so runs are comparable. Text is synthetic and
 * encrypted like real text. The account is marked `seeded`.
 */
export interface HeavySeed {
  email: string;
  documents: number;
  bookChapters: number;
  bookWords: number;
  days: number;
}

export const HEAVY: HeavySeed = {
  email: "heavy@inkwise.test",
  documents: 300,
  bookChapters: 24,
  bookWords: 60_000,
  days: 90,
};

const GENRES = [
  "script",
  "blog",
  "social_post",
  "short_story",
  "technical",
  "email",
] as const;
const WORDS =
  "the script viewer comments week video draft reader point story idea quiet morning train signal phone laptop chapter river city detail claim launch review team".split(
    " ",
  );

/** Small deterministic PRNG (mulberry32) so the seed is reproducible. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function prose(rand: () => number, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    let w = WORDS[Math.floor(rand() * WORDS.length)]!;
    if (i % 14 === 0) w = w[0]!.toUpperCase() + w.slice(1);
    out.push(i % 14 === 13 ? `${w}.` : w);
  }
  return out.join(" ");
}

type Insert = {
  user: (typeof user.$inferInsert)[];
  workspace: (typeof workspace.$inferInsert)[];
  userKey: (typeof userKey.$inferInsert)[];
  book: (typeof book.$inferInsert)[];
  document: (typeof document.$inferInsert)[];
  revision: (typeof revision.$inferInsert)[];
  usageEvent: (typeof usageEvent.$inferInsert)[];
};

export async function buildHeavyUser(
  wrapper: KeyWrapper,
  spec: HeavySeed = HEAVY,
  now = Date.now(),
): Promise<Insert> {
  const rand = rng(42);
  const DAY = 86_400_000;
  const userId = uuidv7(now - spec.days * DAY);
  const workspaceId = uuidv7(now - spec.days * DAY);
  const dek = newDataKey();
  const enc = (table: string, column: string, rowId: string, text: string) =>
    encrypt(dek, text, { userId, table, column, rowId });

  const { wrapped, keyVersion } = await wrapper.wrap(dek, { userId });

  const rows: Insert = {
    user: [
      {
        id: userId,
        userId,
        email: spec.email,
        name: "Heavy Writer (seeded)",
        seeded: true,
        signupSource: "seed",
      },
    ],
    workspace: [{ id: workspaceId, userId }],
    userKey: [{ userId, wrappedDek: wrapped, kekVersion: keyVersion }],
    book: [],
    document: [],
    revision: [],
    usageEvent: [],
  };

  const bookId = uuidv7(now - spec.days * DAY);
  rows.book.push({
    id: bookId,
    userId,
    workspaceId,
    titleEnc: enc("book", "title_enc", bookId, "The River City (seeded)"),
  });

  const chapterWords = Math.floor(spec.bookWords / spec.bookChapters);
  for (let i = 0; i < spec.documents; i++) {
    const inBook = i < spec.bookChapters;
    const created = now - Math.floor(rand() * spec.days) * DAY;
    const docId = uuidv7(created);
    const words = inBook ? chapterWords : 80 + Math.floor(rand() * 1400);
    rows.document.push({
      id: docId,
      userId,
      workspaceId,
      bookId: inBook ? bookId : null,
      position: inBook ? i + 1 : null,
      genre: inBook ? "novel_chapter" : GENRES[i % GENRES.length]!,
      titleEnc: enc(
        "document",
        "title_enc",
        docId,
        inBook ? `Chapter ${i + 1}` : `Draft ${i + 1}: ${prose(rand, 4)}`,
      ),
      wordCount: words,
      createdAt: new Date(created),
      updatedAt: new Date(created + DAY),
    });
    const revisions = 1 + Math.floor(rand() * 4);
    for (let n = 1; n <= revisions; n++) {
      const revId = uuidv7(created + n * 3_600_000);
      rows.revision.push({
        id: revId,
        userId,
        workspaceId,
        documentId: docId,
        number: n,
        kind: "auto",
        origin: "writer",
        // Spec 02 replaces this with encoded Yjs state; until then the snapshot is the text.
        stateEnc: enc(
          "revision",
          "state_enc",
          revId,
          prose(rand, Math.max(20, Math.floor((words * n) / revisions))),
        ),
        wordCount: Math.floor((words * n) / revisions),
        createdAt: new Date(created + n * 3_600_000),
      });
    }
  }

  for (let d = 0; d < spec.days; d++) {
    for (let k = 0; k < 20; k++) {
      const at = now - (spec.days - d) * DAY + k * 600_000;
      rows.usageEvent.push({
        id: uuidv7(at),
        userId,
        env: "local",
        route: k % 4 === 0 ? "style" : "grammar",
        model: "gemini-4-neon",
        promptVersion: "seed@v0",
        tokensIn: 1800,
        tokensCached: 1500,
        tokensOut: 90,
        tokensThinking: 120,
        costMicros: 4500,
        latencyMs: 900 + Math.floor(rand() * 600),
        attempts: 1,
        status: "ok",
        createdAt: new Date(at),
      });
    }
  }
  return rows;
}
