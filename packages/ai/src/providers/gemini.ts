import { GoogleGenAI, HarmBlockThreshold, HarmCategory, ThinkingLevel } from "@google/genai";
import type { ModelProvider, ProviderRequest, ProviderResult } from "../provider.ts";
import { ProviderUnavailableError } from "../provider.ts";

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

/** Gemini Developer API (AI Studio key, paid tier). The key never leaves the server. */
export class GeminiProvider implements ModelProvider {
  private readonly client: GoogleGenAI;

  constructor(apiKey: string) {
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set (paid-tier AI Studio key required).");
    this.client = new GoogleGenAI({ apiKey });
  }

  async generate(req: ProviderRequest): Promise<ProviderResult> {
    let response;
    // Gemini API rejects server deadlines below 10s with HTTP 400 INVALID_ARGUMENT.
    // Clamp the server deadline to >= 10_000 ms and enforce any shorter caller timeout locally.
    const serverTimeoutMs = Math.max(req.timeoutMs, 10_000);
    const localAbort = req.timeoutMs < 10_000 ? AbortSignal.timeout(req.timeoutMs) : undefined;
    const abortSignal =
      req.signal && localAbort
        ? AbortSignal.any([req.signal, localAbort])
        : (req.signal ?? localAbort);
    try {
      response = await this.client.models.generateContent({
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
      });
    } catch (error) {
      const status = (error as { status?: number }).status;
      const retryable = status === undefined || status === 429 || status >= 500;
      // Never include the request (it contains the writer's text) in the error.
      throw new ProviderUnavailableError(`Gemini call failed (${status ?? "network"})`, retryable, status);
    }

    const meta = response.usageMetadata ?? {};
    const usage = {
      input: meta.promptTokenCount ?? 0,
      cached: meta.cachedContentTokenCount ?? 0,
      output: meta.candidatesTokenCount ?? 0,
      thinking: meta.thoughtsTokenCount ?? 0,
    };
    const finish = response.candidates?.[0]?.finishReason;
    if (response.promptFeedback?.blockReason || finish === "SAFETY" || finish === "PROHIBITED_CONTENT") {
      return { status: "blocked", usage };
    }
    const text = response.text ?? "";
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined; // the gateway's schema check records invalid_output
    }
    return { status: "ok", json, usage };
  }
}
