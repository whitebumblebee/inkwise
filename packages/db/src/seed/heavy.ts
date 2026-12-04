import { newDataKey, quoteHash, type KeyWrapper } from "@inkwise/core/crypto";
import { docToYDoc, type DocJson } from "@inkwise/core/doc";
import { INITIAL_HELP_STATE, type HelpState } from "@inkwise/core/help";
import { uuidv7 } from "@inkwise/core/ids";
import type { Category } from "@inkwise/core/rubric";
import * as Y from "yjs";
import { createCodec } from "../repo/codec.ts";
import {
  book,
  document,
  revision,
  skillState,
  suggestion,
  usageEvent,
  user,
  userKey,
  workspace,
  writerProfile,
} from "../schema/index.ts";

/**
 * The heavy user from brief 01: 300 documents, a 60,000-word book and 3 months of history,
 * plus suggestions in every status, writer-profile versions and skill states (Requirement
 * 17.2). Used for performance checks (library, opening a 10,000-word document, history
 * pages). Generated deterministically from a seed so runs are comparable. Text is synthetic
 * and encrypted like real text, through the field codec. The account is marked `seeded`.
 */
export interface HeavySeed {
  email: string;
  documents: number;
  bookChapters: number;
  bookWords: number;
  days: number;
  /** Spread evenly over every suggestion status. */
  suggestions: number;
  profileVersions: number;
  /** At most this many active rubric rules get a skill_state row per seeded genre. */
  skillRules: number;
}

export const HEAVY: HeavySeed = {
  email: "heavy@inkwise.test",
  documents: 300,
  bookChapters: 24,
  bookWords: 60_000,
  days: 90,
  suggestions: 120,
  profileVersions: 3,
  skillRules: 10,
};

/** An active rubric rule, as the seed needs it (loaded from rubric/rules.yaml by run.ts). */
export interface SeedRule {
  id: string;
  category: Category;
}

/** The genres that get skill_state rows (Requirement 17.2: at least 3). */
export const SEED_GENRES = ["blog", "script", "novel_chapter"] as const;

const GENRES = [
  "script",
  "blog",
  "social_post",
  "short_story",
  "technical",
  "email",
] as const;

const STATUSES = suggestion.status.enumValues;
const SEVERITIES = suggestion.severity.enumValues;
const REJECT_REASONS = suggestion.rejectReason.enumValues;

const WORDS =
  "the script viewer comments week video draft reader point story idea quiet morning train signal phone laptop chapter river city detail claim launch review team".split(
    " ",
  );

/** Words per seeded paragraph. */
const PARAGRAPH_WORDS = 70;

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

function words(rand: () => number, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    let w = WORDS[Math.floor(rand() * WORDS.length)]!;
    if (i % 14 === 0) w = w[0]!.toUpperCase() + w.slice(1);
    out.push(i % 14 === 13 || i === n - 1 ? `${w}.` : w);
  }
  return out;
}

const prose = (rand: () => number, n: number) => words(rand, n).join(" ");

/** `n` words of prose as Doc_Schema paragraphs, with the paragraph texts. */
function proseDoc(
  rand: () => number,
  n: number,
): { json: DocJson; paragraphs: string[] } {
  const all = words(rand, n);
  const paragraphs: string[] = [];
  for (let i = 0; i < all.length; i += PARAGRAPH_WORDS)
    paragraphs.push(all.slice(i, i + PARAGRAPH_WORDS).join(" "));
  const json: DocJson = {
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
  return { json, paragraphs };
}

/** Base64 Yjs relative position of `index` in the text of the `block`th top-level paragraph. */
function anchor(ydoc: Y.Doc, block: number, index: number): string {
  const paragraph = ydoc.getXmlFragment("default").get(block) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;
  const rel = Y.createRelativePositionFromTypeIndex(text, index);
  return Buffer.from(Y.encodeRelativePosition(rel)).toString("base64");
}

/** 1-based count of `quote` in the document text up to and including the one at `at`. */
function occurrenceOf(
  paragraphs: string[],
  block: number,
  at: number,
  quote: string,
): number {
  const full = paragraphs.join("\n");
  const offset =
    paragraphs.slice(0, block).reduce((s, p) => s + p.length + 1, 0) + at;
  let n = 0;
  for (
    let i = full.indexOf(quote);
    i !== -1 && i <= offset;
    i = full.indexOf(quote, i + 1)
  )
    n++;
  return n;
}

export type SeedRows = {
  user: (typeof user.$inferInsert)[];
  workspace: (typeof workspace.$inferInsert)[];
  userKey: (typeof userKey.$inferInsert)[];
  book: (typeof book.$inferInsert)[];
  document: (typeof document.$inferInsert)[];
  revision: (typeof revision.$inferInsert)[];
  usageEvent: (typeof usageEvent.$inferInsert)[];
  suggestion: (typeof suggestion.$inferInsert)[];
  writerProfile: (typeof writerProfile.$inferInsert)[];
  skillState: (typeof skillState.$inferInsert)[];
};

interface Target {
  documentId: string;
  revisionId: string;
  createdAt: number;
  ydoc: Y.Doc;
  paragraphs: string[];
}

export async function buildHeavyUser(
  wrapper: KeyWrapper,
  spec: HeavySeed = HEAVY,
  now = Date.now(),
  rules: readonly SeedRule[] = [],
): Promise<SeedRows> {
  if (rules.length === 0)
    throw new Error("the seed needs at least one active rubric rule");
  const rand = rng(42);
  const DAY = 86_400_000;
  const userId = uuidv7(now - spec.days * DAY);
  const workspaceId = uuidv7(now - spec.days * DAY);
  const dek = newDataKey();
  const codec = createCodec(dek, userId);
  const { wrapped, keyVersion } = await wrapper.wrap(dek, { userId });

  const rows: SeedRows = {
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
    suggestion: [],
    writerProfile: [],
    skillState: [],
  };

  const bookId = uuidv7(now - spec.days * DAY);
  rows.book.push({
    id: bookId,
    userId,
    workspaceId,
    titleEnc: codec.seal(
      "book",
      "title_enc",
      bookId,
      "The River City (seeded)",
    ),
  });

  // Suggestion k goes on the latest revision of document k % documents; only those Y.Docs are kept.
  const targetDocs = Math.min(spec.documents, spec.suggestions);
  const targets: Target[] = [];
  const chapterWords = Math.floor(spec.bookWords / spec.bookChapters);
  for (let i = 0; i < spec.documents; i++) {
    const inBook = i < spec.bookChapters;
    const created = now - Math.floor(rand() * spec.days) * DAY;
    const docId = uuidv7(created);
    const docWords = inBook ? chapterWords : 80 + Math.floor(rand() * 1400);
    rows.document.push({
      id: docId,
      userId,
      workspaceId,
      bookId: inBook ? bookId : null,
      position: inBook ? i + 1 : null,
      genre: inBook ? "novel_chapter" : GENRES[i % GENRES.length]!,
      titleEnc: codec.seal(
        "document",
        "title_enc",
        docId,
        inBook ? `Chapter ${i + 1}` : `Draft ${i + 1}: ${prose(rand, 4)}`,
      ),
      wordCount: docWords,
      createdAt: new Date(created),
      updatedAt: new Date(created + DAY),
    });
    const revisions = 1 + Math.floor(rand() * 4);
    for (let n = 1; n <= revisions; n++) {
      const revId = uuidv7(created + n * 3_600_000);
      const revWords = Math.max(20, Math.floor((docWords * n) / revisions));
      // Requirement 12.7: the state is a Doc_Schema document encoded as a Yjs update.
      const { json, paragraphs } = proseDoc(rand, revWords);
      const ydoc = docToYDoc(json);
      rows.revision.push({
        id: revId,
        userId,
        workspaceId,
        documentId: docId,
        number: n,
        kind: "auto",
        origin: "writer",
        stateEnc: codec.seal(
          "revision",
          "state_enc",
          revId,
          Y.encodeStateAsUpdate(ydoc),
        ),
        wordCount: revWords,
        createdAt: new Date(created + n * 3_600_000),
      });
      if (n === revisions && i < targetDocs) {
        targets.push({
          documentId: docId,
          revisionId: revId,
          createdAt: created + n * 3_600_000,
          ydoc,
          paragraphs,
        });
      } else {
        ydoc.destroy();
      }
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

  // A separate stream so the documents above stay the same whatever is added below.
  const srand = rng(7);
  for (let k = 0; k < spec.suggestions; k++) {
    const t = targets[k % targets.length]!;
    const block = Math.floor(srand() * t.paragraphs.length);
    const text = t.paragraphs[block]!;
    const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
    const starts = [0, ...spaces.map((s) => s + 1)];
    const first = Math.floor(srand() * Math.max(1, starts.length - 3));
    const from = starts[first]!;
    const to = spaces[first + 2] ?? text.length;
    const quote = text.slice(from, to);
    const rule = rules[k % rules.length]!;
    const status = STATUSES[k % STATUSES.length]!;
    const at = t.createdAt + (k + 1) * 60_000;
    const id = uuidv7(at);
    const resolved = status !== "open";
    rows.suggestion.push({
      id,
      userId,
      workspaceId,
      documentId: t.documentId,
      revisionId: t.revisionId,
      anchorFrom: anchor(t.ydoc, block, from),
      anchorTo: anchor(t.ydoc, block, to),
      quoteEnc: codec.seal("suggestion", "quote_enc", id, quote),
      occurrence: occurrenceOf(t.paragraphs, block, from, quote),
      quoteHash: quoteHash(dek, quote),
      ruleId: rule.id,
      category: rule.category,
      severity: SEVERITIES[k % SEVERITIES.length]!,
      whatIsWrongEnc: codec.seal(
        "suggestion",
        "what_is_wrong_enc",
        id,
        `"${quote}" breaks ${rule.id} (seeded).`,
      ),
      pointerEnc: codec.seal(
        "suggestion",
        "pointer_enc",
        id,
        `Look again at "${quote}" (seeded).`,
      ),
      rewriteEnc:
        status === "accepted" || status === "edited"
          ? codec.seal(
              "suggestion",
              "rewrite_enc",
              id,
              `${quote} (seeded rewrite)`,
            )
          : null,
      evidenceEnc:
        k % 3 === 0
          ? codec.seal("suggestion", "evidence_enc", id, text.slice(0, 80))
          : null,
      helpLevel: (["1", "2", "3"] as const)[k % 3]!,
      model: "gemini-4-neon",
      promptVersion: "seed@v0",
      status,
      rejectReason:
        status === "rejected"
          ? REJECT_REASONS[k % REJECT_REASONS.length]!
          : null,
      createdAt: new Date(at),
      updatedAt: new Date(resolved ? at + 300_000 : at),
      resolvedAt: resolved ? new Date(at + 300_000) : null,
    });
  }
  for (const t of targets) t.ydoc.destroy();

  for (let v = 1; v <= spec.profileVersions; v++) {
    const at =
      now -
      Math.floor(
        ((spec.profileVersions - v + 1) * spec.days * DAY) /
          (spec.profileVersions + 1),
      );
    const id = uuidv7(at);
    const traits = [
      { trait: "short sentences", evidence: [prose(srand, 8)] },
      { trait: "direct address", evidence: [prose(srand, 6)] },
    ].slice(0, 1 + (v % 2));
    rows.writerProfile.push({
      id,
      userId,
      workspaceId,
      version: v,
      traitsEnc: codec.seal(
        "writer_profile",
        "traits_enc",
        id,
        JSON.stringify(traits),
      ),
      summaryEnc: codec.seal(
        "writer_profile",
        "summary_enc",
        id,
        `Profile version ${v} (seeded).`,
      ),
      createdAt: new Date(at),
    });
  }

  const skillRules = rules.slice(0, spec.skillRules);
  skillRules.forEach((rule, r) => {
    SEED_GENRES.forEach((genre, g) => {
      const level = ([1, 2, 3, "mastered"] as const)[(r + g) % 4]!;
      const day = Math.floor(now / DAY);
      const state: HelpState = {
        ...INITIAL_HELP_STATE,
        level,
        credit: (r + g) % 3,
        fixDays: level === 1 ? [] : [day - 3, day - 1],
        repeats: [],
        selfFixes: level === 1 ? 0 : 2,
      };
      rows.skillState.push({
        id: uuidv7(now - (r + g) * 60_000),
        userId,
        workspaceId,
        ruleId: rule.id,
        genre,
        level:
          level === "mastered"
            ? "mastered"
            : (String(level) as "1" | "2" | "3"),
        state,
        updatedAt: new Date(now - (r + g) * 60_000),
      });
    });
  });

  return rows;
}
