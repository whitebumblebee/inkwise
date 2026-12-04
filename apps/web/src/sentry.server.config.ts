import * as Sentry from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  scrubEvent,
} from "@inkwise/core/observability";

/** Server-side Sentry (Node.js runtime). No document text: see packages/core/src/observability/sentry.ts. */
const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.INKWISE_ENV ?? "local",
    ...(process.env.SENTRY_RELEASE
      ? { release: process.env.SENTRY_RELEASE }
      : {}),
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: (event, hint) => scrubEvent(event, hint),
    beforeBreadcrumb: () => null,
  });
}
