import { and, desc, eq, type SQL } from "drizzle-orm";
import { suggestion } from "../schema/index.ts";
import { isUuid } from "./cursor.ts";
import type { FieldCodec } from "./codec.ts";
import type { Page } from "./documents.ts";
import { after, pageSize, toPage, utcMicros, type PageOpts } from "./page.ts";
import type { ScopeContext } from "./scope.ts";

type Col<K extends keyof typeof suggestion.$inferSelect> =
  (typeof suggestion.$inferSelect)[K];

/** A stored suggestion with its Writer_Text fields decrypted (Requirement 5.4). */
export interface StoredSuggestion {
  id: string;
  documentId: string;
  revisionId: string;
  anchorFrom: string;
  anchorTo: string;
  quote: string;
  occurrence: number;
  quoteHash: string;
  ruleId: string;
  category: Col<"category">;
  severity: Col<"severity">;
  whatIsWrong: string;
  pointer: string;
  rewrite: string | null;
  evidence: string | null;
  helpLevel: Col<"helpLevel">;
  model: string;
  promptVersion: string;
  status: Col<"status">;
  rejectReason: Col<"rejectReason">;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
}

export interface SuggestionsRepo {
  /** One of the user's suggestions, or null when it doesn't exist or belongs to someone else. */
  get(id: string): Promise<StoredSuggestion | null>;
  /**
   * The suggestions on one of the user's revisions, newest first: at most 50, ordered
   * (created_at desc, id desc). Another user's revision id gives an empty page.
   */
  listForRevision(
    revisionId: string,
    opts?: PageOpts,
  ): Promise<Page<StoredSuggestion>>;
}

const columns = {
  id: suggestion.id,
  documentId: suggestion.documentId,
  revisionId: suggestion.revisionId,
  anchorFrom: suggestion.anchorFrom,
  anchorTo: suggestion.anchorTo,
  quoteEnc: suggestion.quoteEnc,
  occurrence: suggestion.occurrence,
  quoteHash: suggestion.quoteHash,
  ruleId: suggestion.ruleId,
  category: suggestion.category,
  severity: suggestion.severity,
  whatIsWrongEnc: suggestion.whatIsWrongEnc,
  pointerEnc: suggestion.pointerEnc,
  rewriteEnc: suggestion.rewriteEnc,
  evidenceEnc: suggestion.evidenceEnc,
  helpLevel: suggestion.helpLevel,
  model: suggestion.model,
  promptVersion: suggestion.promptVersion,
  status: suggestion.status,
  rejectReason: suggestion.rejectReason,
  createdAt: suggestion.createdAt,
  updatedAt: suggestion.updatedAt,
  resolvedAt: suggestion.resolvedAt,
};

type Row = Omit<typeof suggestion.$inferSelect, "userId" | "workspaceId">;

function open(c: FieldCodec, row: Row): StoredSuggestion {
  const {
    quoteEnc,
    whatIsWrongEnc,
    pointerEnc,
    rewriteEnc,
    evidenceEnc,
    ...rest
  } = row;
  const f = (
    col:
      | "quote_enc"
      | "what_is_wrong_enc"
      | "pointer_enc"
      | "rewrite_enc"
      | "evidence_enc",
    b: Buffer,
  ) => c.open("suggestion", col, row.id, b);
  return {
    ...rest,
    quote: f("quote_enc", quoteEnc),
    whatIsWrong: f("what_is_wrong_enc", whatIsWrongEnc),
    pointer: f("pointer_enc", pointerEnc),
    rewrite: rewriteEnc ? f("rewrite_enc", rewriteEnc) : null,
    evidence: evidenceEnc ? f("evidence_enc", evidenceEnc) : null,
  };
}

export function suggestionsRepo({
  tx,
  userId,
  codec,
}: ScopeContext): SuggestionsRepo {
  const own = eq(suggestion.userId, userId);
  return {
    async get(id) {
      if (!isUuid(id)) return null;
      const [row] = await tx
        .select(columns)
        .from(suggestion)
        .where(and(own, eq(suggestion.id, id)));
      if (!row) return null;
      return open(await codec(), row);
    },
    async listForRevision(revisionId, { cursor, limit } = {}) {
      if (!isUuid(revisionId)) return { items: [], nextCursor: null };
      const size = pageSize(limit);
      const conditions: SQL[] = [own, eq(suggestion.revisionId, revisionId)];
      const key = after(cursor, suggestion.createdAt, suggestion.id);
      if (key) conditions.push(key);
      const rows = await tx
        .select({ ...columns, at: utcMicros(suggestion.createdAt) })
        .from(suggestion)
        .where(and(...conditions))
        .orderBy(desc(suggestion.createdAt), desc(suggestion.id))
        .limit(size + 1);
      if (rows.length === 0) return { items: [], nextCursor: null };
      const c = await codec();
      return toPage(rows, size, (page) =>
        page.map(({ at: _at, ...row }) => open(c, row)),
      );
    },
  };
}
