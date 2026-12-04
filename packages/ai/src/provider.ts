import type { TokenUsage } from "./cost.ts";
import { PromptOrderError } from "./errors.ts";
import type { ThinkingLevel } from "./models.ts";

/** Kinds of prompt part, in the only order the gateway accepts (stable first). */
export const PROMPT_PART_KINDS = [
  "system",
  "rubric",
  "genre",
  "profile",
  "examples",
  "context",
  "target",
] as const;
export type PromptPartKind = (typeof PROMPT_PART_KINDS)[number];

export interface PromptPart {
  kind: PromptPartKind;
  text: string;
}

/**
 * Throws `PromptOrderError` unless the kinds follow PROMPT_PART_KINDS order. Each kind is
 * optional and may repeat in place (e.g. two context parts), `system` at most once, and
 * at least one part must follow the system part. Keeps the shared prefix (system, rubric,
 * genre) ahead of per-request text so the implicit prefix cache can match (Requirement 13.4).
 */
export function assertPartOrder(parts: readonly PromptPart[]): void {
  const kinds = parts.map((p) => p.kind);
  let last = -1;
  let systems = 0;
  for (const kind of kinds) {
    const rank = PROMPT_PART_KINDS.indexOf(kind);
    if (rank < 0 || rank < last) throw new PromptOrderError(kinds);
    if (kind === "system") systems++;
    last = rank;
  }
  if (systems > 1 || kinds.length === systems)
    throw new PromptOrderError(kinds);
}

export interface ProviderRequest {
  model: string;
  /** The `system` part; becomes `systemInstruction`. */
  system: string;
  /** The other parts' text, in order, stable first; become `contents` parts. */
  parts: string[];
  responseJsonSchema: unknown;
  thinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Aborted when the caller cancels or the attempt's share of the route timeout runs out. */
  signal?: AbortSignal;
}

export type ProviderResult =
  | { status: "ok"; json: unknown; usage: TokenUsage }
  | { status: "blocked"; usage: TokenUsage };

/** One streamed piece of the response. `usage` is the latest cumulative count, if reported. */
export interface StreamChunk {
  text: string;
  usage?: TokenUsage;
  /** The provider blocked the response for safety; no more chunks follow. */
  blocked?: boolean;
}

export interface ModelProvider {
  generate(req: ProviderRequest): Promise<ProviderResult>;
  /**
   * Streams the response text. Rejects with `ProviderUnavailableError` on provider
   * failures. Optional so a provider can be added for `run` first; `Gateway.stream`
   * refuses a model whose provider lacks it, before the budget is touched.
   */
  generateStream?(req: ProviderRequest): AsyncIterable<StreamChunk>;
}
