import { and, desc, eq } from "drizzle-orm";
import { revision } from "../schema/index.ts";
import { isUuid } from "./cursor.ts";
import type { ScopeContext } from "./scope.ts";

type Kind = (typeof revision.kind.enumValues)[number];
type Origin = (typeof revision.origin.enumValues)[number];

export interface Revision {
  id: string;
  documentId: string;
  number: number;
  kind: Kind;
  origin: Origin;
  name: string | null;
  /** The decrypted Yjs update (Y.encodeStateAsUpdate) at snapshot time. */
  state: Buffer;
  wordCount: number;
  createdAt: Date;
}

export interface RevisionsRepo {
  /**
   * The document's highest-numbered revision, or null when it has none, or the document
   * doesn't exist or belongs to someone else.
   */
  latest(documentId: string): Promise<Revision | null>;
}

export function revisionsRepo({ tx, userId, codec }: ScopeContext): RevisionsRepo {
  return {
    async latest(documentId) {
      if (!isUuid(documentId)) return null;
      const [row] = await tx
        .select({
          id: revision.id,
          documentId: revision.documentId,
          number: revision.number,
          kind: revision.kind,
          origin: revision.origin,
          nameEnc: revision.nameEnc,
          stateEnc: revision.stateEnc,
          wordCount: revision.wordCount,
          createdAt: revision.createdAt,
        })
        .from(revision)
        .where(and(eq(revision.userId, userId), eq(revision.documentId, documentId)))
        .orderBy(desc(revision.number), desc(revision.createdAt), desc(revision.id))
        .limit(1);
      if (!row) return null;
      const { nameEnc, stateEnc, ...rest } = row;
      const c = await codec();
      return {
        ...rest,
        name: nameEnc ? c.open("revision", "name_enc", row.id, nameEnc) : null,
        state: c.openBytes("revision", "state_enc", row.id, stateEnc),
      };
    },
  };
}
