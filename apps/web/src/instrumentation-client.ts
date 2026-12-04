import * as Sentry from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  scrubEvent,
} from "@inkwise/core/observability";

/** Browser Sentry. Session Replay is never enabled (it would record the draft). */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_INKWISE_ENV ?? "local",
    ...(process.env.NEXT_PUBLIC_SENTRY_RELEASE
      ? { release: process.env.NEXT_PUBLIC_SENTRY_RELEASE }
      : {}),
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: (event, hint) => scrubEvent(event, hint),
    beforeBreadcrumb: () => null,
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
