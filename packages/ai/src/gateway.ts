import type { z } from "zod";
import { capsFor, utcDay, type BudgetStore } from "./budget.ts";
import type { Env } from "./budget.config.ts";
import { costMicros, maxCostMicros, type TokenUsage } from "./cost.ts";
import { getModel, type Route, type ThinkingLevel } from "./models.ts";
import { ProviderUnavailableError, type ModelProvider } from "./provider.ts";

export type UsageStatus = "ok" | "invalid_output" | "blocked" | "provider_error" | "timeout" | "budget_exceeded";

/** One row per AI call. Never any text. */
export interface UsageEvent {
  env: Env;
  route: Route;
  userId: string | null;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensThinking: number;
  costMicros: number;
  latencyMs: number;
  status: UsageStatus;
  attempts: number;
}

export interface UsageSink {
  record(event: UsageEvent): Promise<void>;
}

export interface GatewayDeps {
  env: Env;
  providers: Partial<Record<string, ModelProvider>>;
  budget: BudgetStore;
  usage: UsageSink;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunRequest<T> {
  route: Route;
  userId: string | null;
  model: string;
  promptVersion: string;
  system: string;
  parts: string[];
  schema: z.ZodType<T>;
  jsonSchema: unknown;
  thinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Rough input size for the budget reservation; 4 chars per token is a safe over-estimate. */
  estimatedInputTokens?: number;
}

export type RunResult<T> =
  | { status: "ok"; data: T; usage: UsageEvent }
  | { status: "blocked"; usage: UsageEvent }
  | { status: "invalid_output"; usage: UsageEvent };

const ZERO: TokenUsage = { input: 0, cached: 0, output: 0, thinking: 0 };

/** The single entry point for every model call in Inkwise. */
export class Gateway {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: GatewayDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async run<T>(req: RunRequest<T>): Promise<RunResult<T>> {
    const model = getModel(req.model);
    if (!model.thinkingLevels.includes(req.thinking)) {
      throw new Error(`${model.id} doesn't support thinking level ${req.thinking}`);
    }
    const provider = this.deps.providers[model.provider];
    if (!provider) throw new Error(`no provider configured for ${model.provider}`);

    const started = this.now();
    const inputTokens =
      req.estimatedInputTokens ?? Math.ceil([req.system, ...req.parts].join("").length / 3);
    const base = { env: this.deps.env, route: req.route, userId: req.userId, model: model.id, promptVersion: req.promptVersion };
    const emit = async (status: UsageStatus, usage: TokenUsage, cost: number, attempts: number) => {
      const event: UsageEvent = {
        ...base,
        tokensIn: usage.input,
        tokensCached: usage.cached,
        tokensOut: usage.output,
        tokensThinking: usage.thinking,
        costMicros: cost,
        latencyMs: this.now() - started,
        status,
        attempts,
      };
      await this.deps.usage.record(event);
      return event;
    };

    let reservation;
    try {
      reservation = await this.deps.budget.reserve({
        env: this.deps.env,
        route: req.route,
        userId: req.userId,
        micros: maxCostMicros(model, inputTokens, req.maxOutputTokens) * 2, // room for one retry
        day: utcDay(started),
        caps: capsFor(this.deps.env),
      });
    } catch (error) {
      await emit("budget_exceeded", ZERO, 0, 0);
      throw error;
    }

    let spent = 0;
    let attempts = 0;
    let total: TokenUsage = { ...ZERO };
    try {
      for (let invalidRetries = 0; ; ) {
        attempts++;
        const remaining = req.timeoutMs - (this.now() - started);
        if (remaining <= 0) {
          await emit("timeout", total, spent, attempts - 1);
          throw new ProviderUnavailableError("timed out", true);
        }
        let result;
        try {
          result = await provider.generate({
            model: model.id,
            system: req.system,
            parts: req.parts,
            responseJsonSchema: req.jsonSchema,
            thinking: req.thinking,
            maxOutputTokens: req.maxOutputTokens,
            timeoutMs: remaining,
          });
        } catch (error) {
          const left = req.timeoutMs - (this.now() - started);
          const backoff = Math.min(250 * 2 ** (attempts - 1), 2000) * (0.5 + Math.random() / 2);
          if (error instanceof ProviderUnavailableError && error.retryable && left > backoff + 100 && attempts < 4) {
            await this.sleep(backoff);
            continue;
          }
          await emit("provider_error", total, spent, attempts);
          throw error;
        }
        total = addUsage(total, result.usage);
        spent += costMicros(model, result.usage);
        if (result.status === "blocked") {
          return { status: "blocked", usage: await emit("blocked", total, spent, attempts) };
        }
        const parsed = req.schema.safeParse(result.json);
        if (parsed.success) {
          return { status: "ok", data: parsed.data, usage: await emit("ok", total, spent, attempts) };
        }
        if (invalidRetries++ >= 1) {
          return { status: "invalid_output", usage: await emit("invalid_output", total, spent, attempts) };
        }
      }
    } finally {
      await reservation.release(spent);
    }
  }
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output, thinking: a.thinking + b.thinking };
}
