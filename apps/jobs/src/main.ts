import { createServer } from "node:http";
import * as Sentry from "@sentry/node";
import { SENTRY_DATA_COLLECTION, createLogger, scrubEvent } from "@inkwise/core/observability";
const log = createLogger();

/**
 * Inkwise jobs service. Called only by Cloud Tasks (/tasks/*) and Cloud Scheduler (/cron/*)
 * with Google-signed OIDC tokens; the Cloud Run service has no public invoker, so IAM
 * rejects everything else before it reaches this code. Session 0 skeleton: health check
 * and a registry of handlers. Spec 01 adds job_run idempotency; specs 04/05 add the jobs.
 */
if (process.env.SENTRY_DSN) {
  const environment = process.env.INKWISE_ENV ?? "local";
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment,
    ...(process.env.SENTRY_RELEASE ? { release: process.env.SENTRY_RELEASE } : {}),
    tracesSampleRate: environment === "local" ? 1.0 : 0.1,
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: (e) => scrubEvent(e),
    beforeBreadcrumb: () => null,
  });
}

type Handler = (payload: unknown) => Promise<void>;
const handlers: Record<string, Handler> = {};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, service: "jobs" }));
    return;
  }
  const handler = req.method === "POST" ? handlers[url.pathname] : undefined;
  if (!handler) {
    res.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    await handler(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
    res.writeHead(204).end();
  } catch (error) {
    // 5xx makes Cloud Tasks retry with its queue's backoff. Log the job name and error type only.
    Sentry.captureException(error);
    log.error("job_failed", { job: url.pathname }, error);
    res.writeHead(500).end();
  }
});

const port = Number(process.env.PORT ?? 8081);
server.listen(port, "0.0.0.0", () => console.log("jobs listening"));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
