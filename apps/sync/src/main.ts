import { Server } from "@hocuspocus/server";
import * as Sentry from "@sentry/node";
import { SENTRY_DATA_COLLECTION, scrubEvent } from "@inkwise/core/observability";
import { verifyDocToken } from "./doc-token.ts";

/**
 * Inkwise sync server (Hocuspocus v4). Session 0 skeleton: health check, document-token
 * auth, graceful shutdown. Spec 02 adds encrypted load/store in Postgres, store on last
 * disconnect, the server-confirmed "Synced" signal and session-end jobs.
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

const secret = process.env.SYNC_JWT_SECRET ?? "";
const port = Number(process.env.PORT ?? 1234);

const server = new Server({
  name: "inkwise-sync",
  port,
  address: "0.0.0.0",
  quiet: true,
  // Cloud Run sends SIGTERM; we handle it below so pending stores flush first.
  stopOnSignals: false,
  debounce: 2000,
  maxDebounce: 10000,
  websocketOptions: { maxPayload: 8 * 1024 * 1024 },

  async onRequest({ request, response }) {
    if (request.url === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true, service: "sync" }));
      // An empty rejection stops Hocuspocus's default response (see its Server.requestHandler).
      return Promise.reject();
    }
  },

  async onAuthenticate({ token, documentName }) {
    // Fail closed: no secret configured means no connection is accepted.
    const claims = verifyDocToken(token, secret, Date.now());
    if (!claims || claims.doc !== documentName) throw new Error("Not authorized");
    return { userId: claims.sub };
  },
});

await server.listen();
console.log(JSON.stringify({ msg: "sync listening", port }));

let stopping = false;
process.on("SIGTERM", async () => {
  if (stopping) return;
  stopping = true;
  // destroy() runs pending debounced onStoreDocument calls before closing (Hocuspocus v4).
  await server.destroy();
  await Sentry.flush(2000);
  process.exit(0);
});
