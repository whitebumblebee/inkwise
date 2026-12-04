import type { UsageEvent, UsageSink } from "./gateway.ts";

/** Waits before each retry of a failed usage write (design §9, Requirement 14.6). */
export const USAGE_RETRY_DELAYS_MS = [50, 200, 800] as const;

/** The literal Sentry message; never anything from the event or the error. */
export const USAGE_WRITE_FAILED = "usage_event write failed";

/**
 * The one Sentry call this needs, matching `Sentry.captureMessage(message, { tags })`
 * from `@sentry/nextjs` and `@sentry/node` structurally. `packages/ai` has no Sentry
 * dependency: the composition root passes the app's own Sentry module, so the gateway
 * reports through whichever SDK (and `beforeSend` scrubber) the app initialised.
 */
export interface UsageFailureReporter {
  captureMessage(
    message: string,
    context: { tags: { route: string; model: string; status: string } },
  ): unknown;
}

export interface RecordWithRetryDeps {
  sleep: (ms: number) => Promise<void>;
  /** Missing in tests and evals that don't report; the failure is then dropped silently. */
  report?: UsageFailureReporter;
}

/**
 * Writes one usage event: the first attempt, then up to 3 retries after 50, 200 and 800 ms.
 * If every attempt fails it reports to Sentry with route, model and status tags only (no
 * extra, no error message, no user id) and resolves. It never rejects, so a failed write
 * never fails the AI call it meters. Returns whether the event was written.
 */
export async function recordWithRetry(
  sink: UsageSink,
  event: UsageEvent,
  deps: RecordWithRetryDeps,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await sink.record(event);
      return true;
    } catch {
      // The sink's error is deliberately not inspected or forwarded: a driver error can
      // echo row values, and the report carries tags only.
      const wait = USAGE_RETRY_DELAYS_MS[attempt];
      if (wait === undefined) break;
      await deps.sleep(wait);
    }
  }
  deps.report?.captureMessage(USAGE_WRITE_FAILED, {
    tags: { route: event.route, model: event.model, status: event.status },
  });
  return false;
}
