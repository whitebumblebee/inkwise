import { and, desc, eq, sql } from "drizzle-orm";
import { uuidv7 } from "@inkwise/core/ids";
import { writerProfile } from "../schema/index.ts";
import { RepoWriteError, sqlState, UNIQUE_VIOLATION, writeFailed } from "./errors.ts";
import type { ScopeContext } from "./scope.ts";
import { personalWorkspaceId } from "./workspace.ts";

export interface WriterProfile {
  id: string;
  version: number;
  /** JSON text of the traits with their evidence quotes (Writer_Text; spec 04 owns the shape). */
  traits: string;
  summary: string | null;
  createdAt: Date;
}

export interface ProfileInput {
  traits: string;
  summary?: string | null | undefined;
}

export interface ProfilesRepo {
  /** The highest version of the user's profile in their personal workspace, or null. */
  latest(): Promise<WriterProfile | null>;
  /**
   * Adds a new version, one higher than the current highest (Requirement 5.6). Earlier
   * versions never change: the app role has no UPDATE grant on writer_profile. A concurrent
   * insert that takes the same version makes this retry once.
   */
  insert(input: ProfileInput): Promise<{ id: string; version: number; createdAt: Date }>;
}

export function profilesRepo(ctx: ScopeContext): ProfilesRepo {
  const { tx, userId, codec } = ctx;
  const own = eq(writerProfile.userId, userId);
  return {
    async latest() {
      const workspaceId = await personalWorkspaceId(ctx);
      if (!workspaceId) return null;
      const [row] = await tx
        .select({
          id: writerProfile.id,
          version: writerProfile.version,
          traitsEnc: writerProfile.traitsEnc,
          summaryEnc: writerProfile.summaryEnc,
          createdAt: writerProfile.createdAt,
        })
        .from(writerProfile)
        .where(and(own, eq(writerProfile.workspaceId, workspaceId)))
        .orderBy(desc(writerProfile.version))
        .limit(1);
      if (!row) return null;
      const { traitsEnc, summaryEnc, ...rest } = row;
      const c = await codec();
      return {
        ...rest,
        traits: c.open("writer_profile", "traits_enc", row.id, traitsEnc),
        summary: summaryEnc ? c.open("writer_profile", "summary_enc", row.id, summaryEnc) : null,
      };
    },
    async insert({ traits, summary }) {
      const workspaceId = await personalWorkspaceId(ctx);
      if (!workspaceId) throw new RepoWriteError("profiles.insert", undefined, "no workspace");
      const c = await codec();
      const attempt = async () => {
        // A fresh id per attempt: the AAD binds each ciphertext to its row id.
        const id = uuidv7();
        const values = {
          id,
          userId,
          workspaceId,
          version: sql<number>`(select coalesce(max(${writerProfile.version}), 0) + 1 from ${writerProfile}
            where ${writerProfile.userId} = ${userId} and ${writerProfile.workspaceId} = ${workspaceId})`,
          traitsEnc: c.seal("writer_profile", "traits_enc", id, traits),
          summaryEnc: summary == null ? null : c.seal("writer_profile", "summary_enc", id, summary),
        };
        // A savepoint, so a unique violation doesn't abort the whole scope's transaction.
        const [row] = await tx.transaction((sp) =>
          sp
            .insert(writerProfile)
            .values(values)
            .returning({ id: writerProfile.id, version: writerProfile.version, createdAt: writerProfile.createdAt }),
        );
        if (!row) throw new RepoWriteError("profiles.insert", undefined);
        return row;
      };
      try {
        return await attempt();
      } catch (e) {
        if (sqlState(e) !== UNIQUE_VIOLATION) throw writeFailed("profiles.insert", e);
      }
      try {
        return await attempt();
      } catch (e) {
        // Drizzle's error carries the bound ciphertext; rethrow without it.
        throw writeFailed("profiles.insert", e);
      }
    },
  };
}
