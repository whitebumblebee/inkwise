import * as Sentry from "@sentry/nextjs";
import { SENTRY_DATA_COLLECTION, scrubEvent } from "@inkwise/core/observability";

/** Server-side Sentry. No document text: see packages/core/src/observability/sentry.ts. */
export async function register() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.INKWISE_ENV ?? "local",
    tracesSampleRate: 0.1,
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: () => null,
  });
}

export const onRequestError = Sentry.captureRequestError;
