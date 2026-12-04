import type { ModelInfo } from "./models.ts";

export interface TokenUsage {
  /** Total prompt tokens, including cached ones (Gemini promptTokenCount). */
  input: number;
  /** Prompt tokens served from cache (cachedContentTokenCount). */
  cached: number;
  /** Visible output tokens (candidatesTokenCount). */
  output: number;
  /** Thinking tokens (thoughtsTokenCount); billed at the output price. */
  thinking: number;
}

/**
 * One provider token count made safe to bill and store (product-owner decision): a negative,
 * `NaN`, `±Infinity`, `undefined` or non-number value becomes 0, never an error, so a bad
 * provider number can't break the bigint insert or stop the usage_event. A non-integer
 * positive count is rounded up, the same "never under-count" rule as `costMicros`.
 */
export function tokenCount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0
    ? Math.ceil(n)
    : 0;
}

/** Every field of a usage record through `tokenCount`; missing fields become 0. */
export function cleanUsage(
  usage: Partial<Record<keyof TokenUsage, unknown>> | undefined,
): TokenUsage {
  return {
    input: tokenCount(usage?.input),
    cached: tokenCount(usage?.cached),
    output: tokenCount(usage?.output),
    thinking: tokenCount(usage?.thinking),
  };
}

/** Cost in integer micro-dollars (1 USD = 1,000,000). Rounded up so we never under-count. */
export function costMicros(
  model: ModelInfo,
  raw: TokenUsage,
  opts: { batch?: boolean } = {},
): number {
  const usage = cleanUsage(raw);
  const uncached = Math.max(0, usage.input - usage.cached);
  // price is USD per million tokens, so tokens × price = micro-dollars.
  const micros =
    uncached * model.price.input +
    usage.cached * model.price.cachedInput +
    (usage.output + usage.thinking) * model.price.output;
  const discounted = opts.batch ? micros * model.price.batchDiscount : micros;
  return Math.ceil(discounted);
}

/** Worst case for a call, used to reserve budget before calling. */
export function maxCostMicros(
  model: ModelInfo,
  inputTokens: number,
  maxOutputTokens: number,
): number {
  return costMicros(model, {
    input: inputTokens,
    cached: 0,
    output: maxOutputTokens,
    thinking: 0,
  });
}
