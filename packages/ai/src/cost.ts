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

/** Cost in integer micro-dollars (1 USD = 1,000,000). Rounded up so we never under-count. */
export function costMicros(model: ModelInfo, usage: TokenUsage, opts: { batch?: boolean } = {}): number {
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
export function maxCostMicros(model: ModelInfo, inputTokens: number, maxOutputTokens: number): number {
  return costMicros(model, { input: inputTokens, cached: 0, output: maxOutputTokens, thinking: 0 });
}
