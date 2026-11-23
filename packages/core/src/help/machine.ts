/**
 * Help-level state machine for one (user, rule, genre). A pure reducer over events.
 * Session 0 skeleton using the example rules from brief 05; spec 05 documents and
 * finalises the thresholds (docs/help-levels.md) and adds graduation per genre.
 *
 * Levels: 1 pointer → 2 hint → 3 question → mastered. Moving up needs evidence; moving
 * down happens on repeats. Revealed (Show me) or AI-written text never counts as a fix.
 */
export type Level = 1 | 2 | 3 | "mastered";

export type HelpEvent =
  /** The writer changed flagged text so the rule passes, without revealing the rewrite. */
  | { kind: "fixed_self"; at: number }
  /** The writer accepted Inkwise's rewrite after Show me. */
  | { kind: "accepted_rewrite"; at: number }
  /** The rule broke again in the writer's own text. */
  | { kind: "repeat"; at: number }
  /** Text written by Write it for me. Never counts. */
  | { kind: "ai_written"; at: number };

export interface HelpConfig {
  /** Fixes needed to move up one level. */
  fixesToMoveUp: number;
  /** ...spread across at least this many distinct days. */
  distinctDays: number;
  /** An accepted rewrite counts as this fraction of a fix (brief: "much less"). */
  acceptedWeight: number;
  /** Repeats within the window that move help down a level. */
  repeatsToMoveDown: number;
  repeatWindowMs: number;
}

export const DEFAULT_HELP_CONFIG: HelpConfig = {
  fixesToMoveUp: 5,
  distinctDays: 3,
  acceptedWeight: 0.2,
  repeatsToMoveDown: 3,
  repeatWindowMs: 7 * 24 * 60 * 60 * 1000,
};

export interface HelpState {
  level: Level;
  /** Weighted self-fix credit since the last level change. */
  credit: number;
  /** Days (UTC day numbers) with a self-fix since the last level change. */
  fixDays: readonly number[];
  /** Timestamps of repeats since the last level change. */
  repeats: readonly number[];
  /** Self-fixes since the last level change; mastery needs at least one real one. */
  selfFixes: number;
}

export const INITIAL_HELP_STATE: HelpState = {
  level: 1,
  credit: 0,
  fixDays: [],
  repeats: [],
  selfFixes: 0,
};

const ORDER: readonly Level[] = [1, 2, 3, "mastered"];
const DAY_MS = 24 * 60 * 60 * 1000;

export function levelIndex(level: Level): number {
  return ORDER.indexOf(level);
}

function reset(level: Level): HelpState {
  return { ...INITIAL_HELP_STATE, level };
}

export function reduce(state: HelpState, event: HelpEvent, config = DEFAULT_HELP_CONFIG): HelpState {
  switch (event.kind) {
    case "ai_written":
      return state;
    case "repeat": {
      const repeats = [...state.repeats, event.at].filter((t) => event.at - t < config.repeatWindowMs);
      if (repeats.length >= config.repeatsToMoveDown && levelIndex(state.level) > 0) {
        return reset(ORDER[levelIndex(state.level) - 1]!);
      }
      return { ...state, repeats };
    }
    case "accepted_rewrite":
    case "fixed_self": {
      if (state.level === "mastered") return state;
      const selfFix = event.kind === "fixed_self";
      const credit = state.credit + (selfFix ? 1 : config.acceptedWeight);
      const day = Math.floor(event.at / DAY_MS);
      const fixDays = selfFix && !state.fixDays.includes(day) ? [...state.fixDays, day] : state.fixDays;
      const selfFixes = state.selfFixes + (selfFix ? 1 : 0);
      const next = { ...state, credit, fixDays, selfFixes };
      const ready =
        credit >= config.fixesToMoveUp && fixDays.length >= config.distinctDays && selfFixes > 0;
      return ready ? reset(ORDER[levelIndex(state.level) + 1]!) : next;
    }
  }
}

export function replay(events: readonly HelpEvent[], config = DEFAULT_HELP_CONFIG): HelpState {
  return events.reduce((s, e) => reduce(s, e, config), INITIAL_HELP_STATE);
}
