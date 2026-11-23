import type { TokenUsage } from "./cost.ts";
import type { ThinkingLevel } from "./models.ts";

export interface ProviderRequest {
  model: string;
  system: string;
  /** Prompt parts in order, stable first (see prompt-writing steering). */
  parts: string[];
  responseJsonSchema: unknown;
  thinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type ProviderResult =
  | { status: "ok"; json: unknown; usage: TokenUsage }
  | { status: "blocked"; usage: TokenUsage };

/** Raised for retryable provider failures (429, 5xx, timeouts). */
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

export interface ModelProvider {
  generate(req: ProviderRequest): Promise<ProviderResult>;
}
