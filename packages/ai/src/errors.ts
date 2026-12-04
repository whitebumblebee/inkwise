import type { Route, ThinkingLevel } from "./models.ts";

/**
 * Typed gateway errors. Messages carry ids, routes and statuses only, never prompt or
 * writer text (Requirement 19). `UnknownModelError` lives in models.ts and
 * `BudgetExceededError` in budget.ts.
 */

/** Raised for provider failures. `retryable` is true for 429, 5xx, network and timeouts. */
export class ProviderUnavailableError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}

/** The prompt parts are not in the stable-to-volatile order (Requirement 13.4). */
export class PromptOrderError extends Error {
  constructor(readonly kinds: readonly string[]) {
    super(`Prompt parts out of order: ${kinds.join(", ")}. Expected system, rubric, genre, profile, examples, context, target.`);
    this.name = "PromptOrderError";
  }
}

/** The model registry doesn't list this thinking level for the model (Requirement 13.5). */
export class UnsupportedThinkingLevelError extends Error {
  constructor(
    readonly model: string,
    readonly level: string,
    readonly supported: readonly ThinkingLevel[],
  ) {
    super(`${model} doesn't support thinking level ${level} (supported: ${supported.join(", ")}).`);
    this.name = "UnsupportedThinkingLevelError";
  }
}

/** The writer picked a model that has no `offeredFor` entry for the route (Requirement 13.12). */
export class ModelNotOfferedError extends Error {
  constructor(
    readonly model: string,
    readonly route: Route,
  ) {
    super(`${model} is not offered for the ${route} route (no offeredFor.${route} in models.ts).`);
    this.name = "ModelNotOfferedError";
  }
}
