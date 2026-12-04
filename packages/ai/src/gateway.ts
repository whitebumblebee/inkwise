import type { z } from "zod";
import {
  BudgetExceededError,
  capsFor,
  utcDay,
  type BudgetStore,
  type Reservation,
} from "./budget.ts";
import type { Env } from "./budget.config.ts";
import {
  cleanUsage,
  costMicros,
  maxCostMicros,
  type TokenUsage,
} from "./cost.ts";
import {
  ModelNotOfferedError,
  ProviderUnavailableError,
  UnsupportedThinkingLevelError,
} from "./errors.ts";
import {
  getModel,
  isOffered,
  type ModelInfo,
  type Route,
  type ThinkingLevel,
} from "./models.ts";
import {
  assertPartOrder,
  type ModelProvider,
  type PromptPart,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
} from "./provider.ts";
import { createItemScanner, type ScanResult } from "./stream-json.ts";
import { recordWithRetry, type UsageFailureReporter } from "./usage-retry.ts";

export type UsageStatus =
  | "ok"
  | "invalid_output"
  | "blocked"
  | "provider_error"
  | "timeout"
  | "budget_exceeded"
  | "cancelled";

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
  /** Time spent inside provider attempts; `latencyMs - providerMs` is gateway overhead (18.4). */
  providerMs: number;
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
  /** Where a usage write that failed every retry is reported (the app's Sentry module). */
  report?: UsageFailureReporter;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunRequest<T> {
  route: Route;
  userId: string | null;
  model: string;
  promptVersion: string;
  /** Stable first: system, rubric, genre, profile, examples, context, target (13.4). */
  parts: PromptPart[];
  schema: z.ZodType<T>;
  jsonSchema: unknown;
  thinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Rough input size for the budget reservation; 4 chars per token is a safe over-estimate. */
  estimatedInputTokens?: number;
  /** Aborting it aborts the provider request and records a `cancelled` call. */
  signal?: AbortSignal;
  /** True only when the writer picked the model; it must then be offered for the route (13.12). */
  userChoice?: boolean;
}

export type RunResult<T> =
  | { status: "ok"; data: T; usage: UsageEvent }
  | { status: "blocked"; usage: UsageEvent }
  | { status: "invalid_output"; usage: UsageEvent };

export interface StreamRequest<T> extends Omit<RunRequest<unknown>, "schema"> {
  /** The top-level array whose elements stream, e.g. "suggestions". */
  itemsKey: string;
  /** Each element is checked on its own; invalid ones are dropped and counted. */
  itemSchema: z.ZodType<T>;
}

export interface StreamHandle<T> {
  /** Valid items as soon as each is complete. Breaking out of the loop cancels the call. */
  items: AsyncIterable<T>;
  /** Resolves after the usage event is written. Never rejects for provider or budget failures. */
  done: Promise<StreamResult>;
}

export interface StreamResult {
  status: UsageStatus;
  usage: UsageEvent;
  /** Complete elements that failed `JSON.parse` or `itemSchema`. */
  dropped: number;
  /**
   * Set for `budget_exceeded` (`BudgetExceededError`), `timeout` and `provider_error`
   * (`ProviderUnavailableError`, `retryable` tells the caller to show "will retry").
   */
  error?: Error;
}

type Attempt =
  | { kind: "result"; result: ProviderResult }
  | { kind: "error"; error: unknown }
  | { kind: "timeout" }
  | { kind: "cancelled" };

type StreamAttempt = (
  | { kind: "end"; scan: ScanResult }
  | { kind: "blocked" }
  | { kind: "error"; error: unknown }
  | { kind: "timeout" }
  | { kind: "cancelled" }
) & { usage: TokenUsage | undefined };

/** Everything `run` and `stream` resolve before touching the budget or the provider. */
interface Prepared {
  model: ModelInfo;
  provider: ModelProvider;
  system: string;
  parts: string[];
  inputTokens: number;
}

/** The per-attempt abort signal: the caller's signal plus the time left (13.7). */
interface AttemptGuard {
  signal: AbortSignal;
  /** Resolves with the reason once `signal` fires; never rejects. */
  aborted: Promise<"cancelled" | "timeout">;
  why(): "cancelled" | "timeout" | null;
  dispose(): void;
}

interface Meter {
  emit(
    status: UsageStatus,
    usage: TokenUsage,
    cost: number,
    attempts: number,
  ): Promise<UsageEvent>;
  addProviderMs(ms: number): void;
}

const ZERO: TokenUsage = { input: 0, cached: 0, output: 0, thinking: 0 };

const timeoutError = (ms: number) =>
  new ProviderUnavailableError(`timed out after ${ms} ms`, true);

/** The single entry point for every model call in Inkwise. */
export class Gateway {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: GatewayDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async run<T>(req: RunRequest<T>): Promise<RunResult<T>> {
    const { model, provider, system, parts, inputTokens } = this.prepare(req);
    const started = this.now();
    const meter = this.meter(req, model, started);

    let reservation;
    try {
      reservation = await this.reserve(req, model, inputTokens, started);
    } catch (error) {
      await meter.emit("budget_exceeded", ZERO, 0, 0);
      throw error;
    }

    let spent = 0;
    let attempts = 0;
    let total: TokenUsage = { ...ZERO };
    try {
      for (let invalidRetries = 0; ; ) {
        if (req.signal?.aborted) {
          await meter.emit("cancelled", total, spent, attempts);
          throw req.signal.reason;
        }
        const remaining = req.timeoutMs - (this.now() - started);
        if (remaining <= 0) {
          await meter.emit("timeout", total, spent, attempts);
          throw timeoutError(req.timeoutMs);
        }
        attempts++;
        const attemptStarted = this.now();
        const outcome = await this.attempt(
          provider,
          this.providerRequest(req, model, system, parts, remaining),
          remaining,
          req.signal,
        );
        meter.addProviderMs(this.now() - attemptStarted);

        if (outcome.kind === "cancelled") {
          await meter.emit("cancelled", total, spent, attempts);
          throw req.signal!.reason;
        }
        if (outcome.kind === "timeout") {
          // The attempt had all the time that was left, so there is nothing to retry with.
          await meter.emit("timeout", total, spent, attempts);
          throw timeoutError(req.timeoutMs);
        }
        if (outcome.kind === "error") {
          const backoff = this.retryDelay(
            outcome.error,
            attempts,
            started,
            req,
          );
          if (backoff !== null) {
            await this.sleep(backoff);
            continue;
          }
          await meter.emit("provider_error", total, spent, attempts);
          throw outcome.error;
        }
        const { result } = outcome;
        total = addUsage(total, result.usage);
        spent += costMicros(model, result.usage);
        if (result.status === "blocked") {
          return {
            status: "blocked",
            usage: await meter.emit("blocked", total, spent, attempts),
          };
        }
        const parsed = req.schema.safeParse(result.json);
        if (parsed.success) {
          return {
            status: "ok",
            data: parsed.data,
            usage: await meter.emit("ok", total, spent, attempts),
          };
        }
        if (invalidRetries++ >= 1) {
          return {
            status: "invalid_output",
            usage: await meter.emit("invalid_output", total, spent, attempts),
          };
        }
      }
    } finally {
      await reservation.release(spent);
    }
  }

  /**
   * Streams the elements of `{ [itemsKey]: [...] }` as they complete (design §9, 13.2).
   * Refusals (part order, unknown model, thinking level, offer, no streaming provider)
   * throw synchronously, before the budget or the provider. Everything after that ends
   * in `done`, which resolves once exactly one usage event is written (14.1).
   */
  stream<T>(req: StreamRequest<T>): StreamHandle<T> {
    const prepared = this.prepare(req);
    if (!prepared.provider.generateStream)
      throw new Error(`provider ${prepared.model.provider} can't stream`);
    const stop = new AbortController();
    const cancel = req.signal
      ? AbortSignal.any([req.signal, stop.signal])
      : stop.signal;
    const queue = new ItemQueue<T>(() =>
      stop.abort(new DOMException("stream closed by the caller", "AbortError")),
    );
    const done = this.produce(req, prepared, cancel, queue).finally(() =>
      queue.close(),
    );
    return { items: queue, done };
  }

  private async produce<T>(
    req: StreamRequest<T>,
    { model, provider, system, parts, inputTokens }: Prepared,
    cancel: AbortSignal,
    queue: ItemQueue<T>,
  ): Promise<StreamResult> {
    const started = this.now();
    const meter = this.meter(req, model, started);
    let dropped = 0;
    let yielded = 0;
    let spent = 0;
    let attempts = 0;
    let total: TokenUsage = { ...ZERO };
    const finish = async (
      status: UsageStatus,
      error?: Error,
    ): Promise<StreamResult> => ({
      status,
      usage: await meter.emit(status, total, spent, attempts),
      dropped,
      ...(error ? { error } : {}),
    });

    let reservation: Reservation;
    try {
      reservation = await this.reserve(req, model, inputTokens, started);
    } catch (error) {
      if (error instanceof BudgetExceededError)
        return finish("budget_exceeded", error);
      await meter.emit("budget_exceeded", ZERO, 0, 0);
      throw error; // the budget store itself failed; not a provider failure
    }

    const onItem = (raw: string) => {
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        dropped++;
        return;
      }
      const parsed = req.itemSchema.safeParse(value);
      if (!parsed.success) {
        dropped++;
        return;
      }
      yielded++;
      queue.push(parsed.data);
    };

    try {
      for (let invalidRetries = 0; ; ) {
        if (cancel.aborted) return await finish("cancelled");
        const remaining = req.timeoutMs - (this.now() - started);
        if (remaining <= 0)
          return await finish("timeout", timeoutError(req.timeoutMs));
        attempts++;
        const attemptStarted = this.now();
        const outcome = await this.streamAttempt(
          provider,
          this.providerRequest(req, model, system, parts, remaining),
          remaining,
          cancel,
          req.itemsKey,
          onItem,
        );
        meter.addProviderMs(this.now() - attemptStarted);
        // Cancelled before the provider reported usage: bill the input estimate (design §9.5).
        const used =
          outcome.usage ??
          (outcome.kind === "cancelled"
            ? { ...ZERO, input: inputTokens }
            : ZERO);
        total = addUsage(total, used);
        spent += costMicros(model, used);

        switch (outcome.kind) {
          case "cancelled":
            return await finish("cancelled");
          case "timeout":
            return await finish("timeout", timeoutError(req.timeoutMs));
          case "blocked":
            return await finish("blocked");
          case "error": {
            // Retrying after an item was delivered would duplicate or contradict it.
            const backoff =
              yielded === 0
                ? this.retryDelay(outcome.error, attempts, started, req)
                : null;
            if (backoff !== null) {
              await sleepUnlessAborted(this.sleep, backoff, cancel);
              continue;
            }
            return await finish(
              "provider_error",
              outcome.error instanceof Error
                ? outcome.error
                : new ProviderUnavailableError("stream failed", false),
            );
          }
          case "end":
            if (yielded > 0 || isItemsObject(outcome.scan, req.itemsKey))
              return await finish("ok");
            if (invalidRetries++ >= 1) return await finish("invalid_output");
        }
      }
    } finally {
      await reservation.release(spent);
    }
  }

  /** The refusals shared by `run` and `stream`, in order, before budget or provider (13.4–13.12). */
  private prepare(req: Omit<RunRequest<unknown>, "schema">): Prepared {
    assertPartOrder(req.parts);
    const model = getModel(req.model);
    if (!model.thinkingLevels.includes(req.thinking)) {
      throw new UnsupportedThinkingLevelError(
        model.id,
        req.thinking,
        model.thinkingLevels,
      );
    }
    if (req.userChoice && !isOffered(model, req.route))
      throw new ModelNotOfferedError(model.id, req.route);
    const provider = this.deps.providers[model.provider];
    if (!provider)
      throw new Error(`no provider configured for ${model.provider}`);
    return {
      model,
      provider,
      system: req.parts.find((p) => p.kind === "system")?.text ?? "",
      parts: req.parts.filter((p) => p.kind !== "system").map((p) => p.text),
      inputTokens:
        req.estimatedInputTokens ??
        Math.ceil(req.parts.map((p) => p.text).join("").length / 3),
    };
  }

  private reserve(
    req: Omit<RunRequest<unknown>, "schema">,
    model: ModelInfo,
    inputTokens: number,
    started: number,
  ): Promise<Reservation> {
    return this.deps.budget.reserve({
      env: this.deps.env,
      route: req.route,
      userId: req.userId,
      micros: maxCostMicros(model, inputTokens, req.maxOutputTokens) * 2, // room for one retry
      day: utcDay(started),
      caps: capsFor(this.deps.env),
    });
  }

  private meter(
    req: Omit<RunRequest<unknown>, "schema">,
    model: ModelInfo,
    started: number,
  ): Meter {
    let providerMs = 0;
    return {
      addProviderMs: (ms) => {
        providerMs += ms;
      },
      emit: async (status, usage, cost, attempts) => {
        const event: UsageEvent = {
          env: this.deps.env,
          route: req.route,
          userId: req.userId,
          model: model.id,
          promptVersion: req.promptVersion,
          tokensIn: usage.input,
          tokensCached: usage.cached,
          tokensOut: usage.output,
          tokensThinking: usage.thinking,
          costMicros: cost,
          latencyMs: this.now() - started,
          providerMs,
          status,
          attempts,
        };
        // Retries, then reports; never throws, so a failed write never fails the call (14.6).
        await recordWithRetry(this.deps.usage, event, {
          sleep: this.sleep,
          ...(this.deps.report ? { report: this.deps.report } : {}),
        });
        return event;
      },
    };
  }

  private providerRequest(
    req: Omit<RunRequest<unknown>, "schema">,
    model: ModelInfo,
    system: string,
    parts: string[],
    remaining: number,
  ): ProviderRequest {
    return {
      model: model.id,
      system,
      parts,
      responseJsonSchema: req.jsonSchema,
      thinking: req.thinking,
      maxOutputTokens: req.maxOutputTokens,
      timeoutMs: remaining,
    };
  }

  /** Jittered backoff for a retryable error while time remains (13.6), else null. */
  private retryDelay(
    error: unknown,
    attempts: number,
    started: number,
    req: { timeoutMs: number },
  ): number | null {
    const left = req.timeoutMs - (this.now() - started);
    const backoff =
      Math.min(250 * 2 ** (attempts - 1), 2000) * (0.5 + Math.random() / 2);
    return error instanceof ProviderUnavailableError &&
      error.retryable &&
      left > backoff + 100 &&
      attempts < 4
      ? backoff
      : null;
  }

  /**
   * `AbortSignal.any([caller, timeout(remaining)])` for one attempt. The timeout is a
   * cleared `setTimeout` rather than `AbortSignal.timeout`, so no timer outlives the
   * attempt and fake clocks can drive it.
   */
  private guard(
    remaining: number,
    caller: AbortSignal | undefined,
  ): AttemptGuard {
    const timeout = new AbortController();
    const timer = setTimeout(
      () =>
        timeout.abort(new DOMException("attempt timed out", "TimeoutError")),
      remaining,
    );
    const signal = caller
      ? AbortSignal.any([caller, timeout.signal])
      : timeout.signal;
    const why = () =>
      caller?.aborted ? "cancelled" : timeout.signal.aborted ? "timeout" : null;
    let onAbort = () => {};
    const aborted = new Promise<"cancelled" | "timeout">((resolve) => {
      onAbort = () => resolve(why() ?? "timeout");
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    return {
      signal,
      aborted,
      why,
      dispose: () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      },
    };
  }

  /**
   * One provider attempt. The gateway races the provider against the guard's signal
   * itself, so it returns on time even when a provider ignores the signal (13.7).
   */
  private async attempt(
    provider: ModelProvider,
    req: ProviderRequest,
    remaining: number,
    caller: AbortSignal | undefined,
  ): Promise<Attempt> {
    const g = this.guard(remaining, caller);
    const call = (async () =>
      provider.generate({ ...req, signal: g.signal }))().then(
      (result): Attempt => ({ kind: "result", result }),
    );
    try {
      return await Promise.race([
        call,
        g.aborted.then((kind): Attempt => ({ kind })),
      ]);
    } catch (error) {
      // A provider that honours the signal rejects when it fires; report why it fired.
      const why = g.why();
      return why ? { kind: why } : { kind: "error", error };
    } finally {
      g.dispose();
      call.catch(() => {}); // a provider that loses the race may reject later; that's expected
    }
  }

  /**
   * One streaming attempt: every `next()` races the guard, so a provider that stalls
   * mid-stream or ignores its signal still ends on time or on cancel.
   */
  private async streamAttempt(
    provider: ModelProvider,
    req: ProviderRequest,
    remaining: number,
    caller: AbortSignal,
    itemsKey: string,
    onItem: (raw: string) => void,
  ): Promise<StreamAttempt> {
    const g = this.guard(remaining, caller);
    const scanner = createItemScanner(itemsKey);
    let usage: TokenUsage | undefined;
    let it: AsyncIterator<StreamChunk> | undefined;
    let exhausted = false;
    try {
      it = provider.generateStream!({ ...req, signal: g.signal })[
        Symbol.asyncIterator
      ]();
      for (;;) {
        const next = await Promise.race([it.next(), g.aborted]);
        if (typeof next === "string") return { kind: next, usage };
        if (next.done) {
          exhausted = true;
          return { kind: "end", scan: scanner.finish(), usage };
        }
        if (next.value.usage) usage = next.value.usage;
        if (next.value.blocked) return { kind: "blocked", usage };
        for (const raw of scanner.push(next.value.text)) onItem(raw);
      }
    } catch (error) {
      const why = g.why();
      return why ? { kind: why, usage } : { kind: "error", error, usage };
    } finally {
      g.dispose();
      if (it?.return && !exhausted) {
        // Stop the provider's stream; it may reject as it unwinds after the abort.
        const close = it.return.bind(it);
        void Promise.resolve()
          .then(() => close())
          .catch(() => {});
      }
    }
  }
}

/** True when the whole buffer is `{ [itemsKey]: [...] }` (design §9 step 4). */
function isItemsObject(scan: ScanResult, itemsKey: string): boolean {
  if (scan.status !== "complete") return false;
  let value: unknown;
  try {
    value = JSON.parse(scan.buffer);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    return false;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as Record<string, unknown>)[itemsKey])
  );
}

/** Sleeps, but wakes early when `signal` fires so a cancelled stream ends at once. */
async function sleepUnlessAborted(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  let onAbort = () => {};
  const aborted = new Promise<void>((resolve) => {
    onAbort = () => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([sleep(ms), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Single-consumer async queue behind `StreamHandle.items`. */
class ItemQueue<T> implements AsyncIterable<T> {
  private readonly buffered: T[] = [];
  private closed = false;
  private waiting: ((r: IteratorResult<T>) => void) | null = null;

  constructor(private readonly onReturn: () => void) {}

  push(item: T): void {
    if (this.closed) return;
    const w = this.waiting;
    if (w) {
      this.waiting = null;
      w({ value: item, done: false });
    } else this.buffered.push(item);
  }

  close(): void {
    this.closed = true;
    const w = this.waiting;
    if (w) {
      this.waiting = null;
      w({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.buffered.length > 0)
          return Promise.resolve({
            value: this.buffered.shift()!,
            done: false,
          });
        if (this.closed)
          return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => (this.waiting = resolve));
      },
      return: () => {
        this.buffered.length = 0;
        this.close();
        this.onReturn();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** Sums usage; `b` comes from a provider, so its counts are clamped first (cost.ts). */
function addUsage(a: TokenUsage, raw: TokenUsage): TokenUsage {
  const b = cleanUsage(raw);
  return {
    input: a.input + b.input,
    cached: a.cached + b.cached,
    output: a.output + b.output,
    thinking: a.thinking + b.thinking,
  };
}
