import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { HelpState, Level } from "@inkwise/core/help";
import { uuidv7 } from "@inkwise/core/ids";
import { skillState } from "../schema/index.ts";
import type { Page } from "./documents.ts";
import { RepoWriteError, writeFailed } from "./errors.ts";
import { after, pageSize, toPage, utcMicros, type PageOpts } from "./page.ts";
import type { ScopeContext } from "./scope.ts";
import { personalWorkspaceId } from "./workspace.ts";

type Genre = (typeof skillState.genre.enumValues)[number];
type DbLevel = (typeof skillState.level.enumValues)[number];

export interface SkillState {
  id: string;
  ruleId: string;
  genre: Genre;
  level: Level;
  /** The stored counters, or null when the stored JSON is not a valid HelpState. */
  state: HelpState | null;
  updatedAt: Date;
}

export interface SkillStateInput {
  ruleId: string;
  genre: Genre;
  /** Counters and day stamps only (no text); its `level` is stored in the `level` column too. */
  state: HelpState;
}

export interface SkillStatesRepo {
  /** The user's skill states in their personal workspace: at most 50, ordered (updated_at desc, id desc). */
  list(opts?: PageOpts): Promise<Page<SkillState>>;
  /** Inserts or replaces the one row for (user, workspace, rule, genre) (Requirement 5.7). */
  upsert(input: SkillStateInput): Promise<SkillState>;
}

const toDbLevel = (level: Level): DbLevel => (level === "mastered" ? "mastered" : String(level) as DbLevel);
const fromDbLevel = (level: DbLevel): Level => (level === "mastered" ? "mastered" : (Number(level) as 1 | 2 | 3));

const isLevel = (v: unknown): v is Level => v === 1 || v === 2 || v === 3 || v === "mastered";
const isNumList = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** True when `v` is exactly a HelpState: numbers and day stamps, no other keys, no text. */
export function isHelpState(v: unknown): v is HelpState {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const keys = ["level", "credit", "fixDays", "repeats", "selfFixes"];
  return (
    Object.keys(o).length === keys.length &&
    keys.every((k) => k in o) &&
    isLevel(o.level) &&
    typeof o.credit === "number" &&
    Number.isFinite(o.credit) &&
    isNumList(o.fixDays) &&
    isNumList(o.repeats) &&
    Number.isInteger(o.selfFixes)
  );
}

const RULE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

const columns = {
  id: skillState.id,
  ruleId: skillState.ruleId,
  genre: skillState.genre,
  level: skillState.level,
  state: skillState.state,
  updatedAt: skillState.updatedAt,
};

function toSkillState(row: {
  id: string;
  ruleId: string;
  genre: Genre;
  level: DbLevel;
  state: unknown;
  updatedAt: Date;
}): SkillState {
  return { ...row, level: fromDbLevel(row.level), state: isHelpState(row.state) ? row.state : null };
}

export function skillStatesRepo(ctx: ScopeContext): SkillStatesRepo {
  const { tx, userId } = ctx;
  const own = eq(skillState.userId, userId);
  return {
    async list({ cursor, limit } = {}) {
      const workspaceId = await personalWorkspaceId(ctx);
      if (!workspaceId) return { items: [], nextCursor: null };
      const size = pageSize(limit);
      const conditions: SQL[] = [own, eq(skillState.workspaceId, workspaceId)];
      const key = after(cursor, skillState.updatedAt, skillState.id);
      if (key) conditions.push(key);
      const rows = await tx
        .select({ ...columns, at: utcMicros(skillState.updatedAt) })
        .from(skillState)
        .where(and(...conditions))
        .orderBy(desc(skillState.updatedAt), desc(skillState.id))
        .limit(size + 1);
      return toPage(rows, size, (page) => page.map(({ at: _at, ...row }) => toSkillState(row)));
    },
    async upsert({ ruleId, genre, state }) {
      // Validated here so no text can reach the plaintext jsonb column. Messages name the
      // field, never its value.
      if (typeof ruleId !== "string" || !RULE_ID.test(ruleId))
        throw new RepoWriteError("skillStates.upsert", undefined, "invalid ruleId");
      if (!skillState.genre.enumValues.includes(genre))
        throw new RepoWriteError("skillStates.upsert", undefined, "invalid genre");
      if (!isHelpState(state)) throw new RepoWriteError("skillStates.upsert", undefined, "invalid state");
      const workspaceId = await personalWorkspaceId(ctx);
      if (!workspaceId) throw new RepoWriteError("skillStates.upsert", undefined, "no workspace");
      const stored: HelpState = {
        level: state.level,
        credit: state.credit,
        fixDays: [...state.fixDays],
        repeats: [...state.repeats],
        selfFixes: state.selfFixes,
      };
      const level = toDbLevel(state.level);
      try {
        const [row] = await tx
          .insert(skillState)
          .values({ id: uuidv7(), userId, workspaceId, ruleId, genre, level, state: stored })
          .onConflictDoUpdate({
            target: [skillState.userId, skillState.workspaceId, skillState.ruleId, skillState.genre],
            set: { level, state: stored, updatedAt: sql`now()` },
            // The conflicting row is the caller's own (RLS); this keeps that explicit.
            setWhere: eq(skillState.userId, userId),
          })
          .returning(columns);
        if (!row) throw new RepoWriteError("skillStates.upsert", undefined);
        return toSkillState(row);
      } catch (e) {
        if (e instanceof RepoWriteError) throw e;
        throw writeFailed("skillStates.upsert", e);
      }
    },
  };
}
