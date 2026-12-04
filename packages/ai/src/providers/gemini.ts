import {
  FinishReason,
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  ThinkingLevel,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { cleanUsage, type TokenUsage } from "../cost.ts";
import { ProviderUnavailableError } from "../errors.ts";
import type {
  ModelProvider,
  ProviderRequest,
  ProviderResult,
  StreamChunk,
} from "../provider.ts";

const THINKING: Record<ProviderRequest["thinking"], ThinkingLevel> = {
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
  XHIGH: ThinkingLevel.XHIGH,
};

// Fiction contains violence; review it rather than refuse. The most permissive setting
// the API accepts for each category.
const SAFETY = [
  HarmCategory.HARM_CATEGORY_HARASSMENT,
  HarmCategory.HARM_CATEGORY_HATE_SPEECH,
  HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
  HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
].map((category) => ({ category, threshold: HarmBlockThreshold.BLOCK_NONE }));

const BLOCKING_FINISH: ReadonlySet<string> = new Set([
  FinishReason.SAFETY,
  FinishReason.PROHIBITED_CONTENT,
]);

/**
 * Token counts from a response's `usageMetadata`, or undefined when it carries none. Each
 * count goes through `cleanUsage`, so a missing, negative or non-finite number is 0.
 */
export function usageOf(
  response: Pick<GenerateContentResponse, "usageMetadata">,
): TokenUsage | undefined {
  const meta = response.usageMetadata;
  if (!meta) return undefined;
  return cleanUsage({
    input: meta.promptTokenCount,
    cached: meta.cachedContentTokenCount,
    output: meta.candidatesTokenCount,
    thinking: meta.thoughtsTokenCount,
  });
}

/** True when the prompt was blocked or the candidate stopped for safety. */
export function isBlocked(
  response: Pick<GenerateContentResponse, "promptFeedback" | "candidates">,
): boolean {
  const finish = response.candidates?.[0]?.finishReason;
  return (
    !!response.promptFeedback?.blockReason ||
    (finish !== undefined && BLOCKING_FINISH.has(finish))
  );
}

/** Never includes the request (it contains the writer's text) in the error. */
function toProviderError(error: unknown): ProviderUnavailableError {
  const status = (error as { status?: number }).status;
  const retryable = status === undefined || status === 429 || status >= 500;
  return new ProviderUnavailableError(
    `Gemini call failed (${status ?? "network"})`,
    retryable,
    status,
  );
}

/** Gemini Developer API (AI Studio key, paid tier). The key never leaves the server. */
export class GeminiProvider implements ModelProvider {
  private readonly client: GoogleGenAI;

  constructor(apiKey: string) {
    if (!apiKey)
      throw new Error(
        "GEMINI_API_KEY is not set (paid-tier AI Studio key required).",
      );
    this.client = new GoogleGenAI({ apiKey });
  }

  private params(req: ProviderRequest): GenerateContentParameters {
    // Gemini API rejects server deadlines below 10s with HTTP 400 INVALID_ARGUMENT.
    // Clamp the server deadline to >= 10_000 ms and enforce any shorter caller timeout locally.
    const serverTimeoutMs = Math.max(req.timeoutMs, 10_000);
    const localAbort =
      req.timeoutMs < 10_000 ? AbortSignal.timeout(req.timeoutMs) : undefined;
    const abortSignal =
      req.signal && localAbort
        ? AbortSignal.any([req.signal, localAbort])
        : (req.signal ?? localAbort);
    return {
      model: req.model,
      contents: [{ role: "user", parts: req.parts.map((text) => ({ text })) }],
      config: {
        systemInstruction: req.system,
        responseMimeType: "application/json",
        responseJsonSchema: req.responseJsonSchema,
        // Always explicit: Neon defaults to HIGH, and rejects MINIMAL / thinkingBudget.
        thinkingConfig: { thinkingLevel: THINKING[req.thinking] },
        maxOutputTokens: req.maxOutputTokens,
        safetySettings: SAFETY,
        httpOptions: { timeout: serverTimeoutMs },
        ...(abortSignal ? { abortSignal } : {}),
      },
    };
  }

  async generate(req: ProviderRequest): Promise<ProviderResult> {
    let response;
    try {
      response = await this.client.models.generateContent(this.params(req));
    } catch (error) {
      throw toProviderError(error);
    }

    const usage = usageOf(response) ?? {
      input: 0,
      cached: 0,
      output: 0,
      thinking: 0,
    };
    if (isBlocked(response)) return { status: "blocked", usage };
    const text = response.text ?? "";
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined; // the gateway's schema check records invalid_output
    }
    return { status: "ok", json, usage };
  }

  /**
   * `generateContentStream` with the same config. `usageMetadata` is cumulative, so each
   * chunk carries the latest one seen. A block (prompt feedback, which arrives only in the
   * first chunk, or a SAFETY / PROHIBITED_CONTENT finish) yields one `blocked` chunk and ends.
   */
  async *generateStream(req: ProviderRequest): AsyncGenerator<StreamChunk> {
    let usage: TokenUsage | undefined;
    let stream: AsyncGenerator<GenerateContentResponse>;
    try {
      stream = await this.client.models.generateContentStream(this.params(req));
    } catch (error) {
      throw toProviderError(error);
    }
    const it = stream[Symbol.asyncIterator]();
    try {
      for (;;) {
        let next: IteratorResult<GenerateContentResponse>;
        try {
          next = await it.next();
        } catch (error) {
          throw toProviderError(error);
        }
        if (next.done) return;
        const chunk = next.value;
        usage = usageOf(chunk) ?? usage;
        if (isBlocked(chunk)) {
          yield { text: "", blocked: true, ...(usage ? { usage } : {}) };
          return;
        }
        yield { text: chunk.text ?? "", ...(usage ? { usage } : {}) };
      }
    } finally {
      // The gateway stopped reading (cancel, block, timeout): close the SDK stream too.
      await it.return(undefined).catch(() => undefined);
    }
  }
}
