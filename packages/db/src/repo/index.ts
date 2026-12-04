// The scoped repository: the only way apps reach user data (db steering, Requirement 6.1).
// The system-scope helper in scope.ts is deliberately not exported: only repo/auth.ts,
// budget.ts and usage.ts may use it.
export {
  createDb,
  type Database,
  type Db,
  type ScopeContext,
  type Tx,
  type UserRepo,
} from "./scope.ts";
export { KeySource, withKeySource, type StoredKey } from "./keys.ts";
export {
  createCodec,
  ENC_COLUMNS,
  type EncColumn,
  type EncTable,
  type FieldCodec,
} from "./codec.ts";
export { decodeCursor, encodeCursor, type CursorKey } from "./cursor.ts";
export {
  PAGE_MAX,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentsRepo,
  type Page,
} from "./documents.ts";
export { LIST_MAX, type PageOpts } from "./page.ts";
export { RepoWriteError } from "./errors.ts";
export type { Book, BooksRepo } from "./books.ts";
export type { Revision, RevisionsRepo } from "./revisions.ts";
export type { StoredSuggestion, SuggestionsRepo } from "./suggestions.ts";
export type { ProfileInput, ProfilesRepo, WriterProfile } from "./profiles.ts";
export {
  isHelpState,
  type SkillState,
  type SkillStateInput,
  type SkillStatesRepo,
} from "./skill-states.ts";
export type { UsageEventRow, UsageReadRepo } from "./usage-read.ts";
export {
  deleteAccount,
  type AccountRepo,
  type AccountSummary,
  type DeletionResult,
} from "./account.ts";
export {
  PgBudgetStore,
  STALE_AFTER_MS,
  type BudgetCapsLike,
  type BudgetEnv,
  type BudgetReserveRequest,
  type BudgetScope,
  type PgBudgetStoreDeps,
  type PgReservation,
} from "./budget.ts";
export {
  PgUsageSink,
  usageSummary,
  type UsageEnv,
  type UsageEventLike,
  type UsageStatusLike,
  type UsageSummaryRow,
} from "./usage.ts";
export { connect } from "./connect.ts";
export {
  authRepo,
  MagicLinkRateLimited,
  sessionTokenHash,
  type AuthAccount,
  type AuthAccountInput,
  type AuthRepo,
  type AuthRepoDeps,
  type AuthSession,
  type AuthUser,
  type AuthVerificationToken,
  type CreateUserInput,
} from "./auth.ts";
