/**
 * Shared Sentry options for every Inkwise runtime (web server, web client, sync, jobs).
 * Sentry SDK v11 collects HTTP bodies, GenAI inputs/outputs, database query data and
 * stack-frame local variables by default (MIGRATION.md, "sendDefaultPii is replaced by
 * dataCollection"). Any of those can contain a writer's draft, so every category is off.
 * No Sentry import here, so this stays framework-free and testable.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: ["user-agent", "content-type", "content-length"] },
    response: false,
  },
  httpBodies: [] as never[],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

interface EventLike {
  message?: string;
  request?: {
    data?: unknown;
    query_string?: unknown;
    cookies?: unknown;
    url?: string;
  };
  breadcrumbs?: { message?: string; data?: unknown; category?: string }[];
  extra?: unknown;
  contexts?: Record<string, unknown>;
  exception?: {
    values?: {
      value?: string;
      stacktrace?: {
        frames?: {
          vars?: unknown;
          context_line?: string;
          pre_context?: unknown;
          post_context?: unknown;
        }[];
      };
    }[];
  };
}

const MAX_MESSAGE = 200;

/**
 * Last line of defence in beforeSend: drops request bodies, breadcrumb payloads, extras,
 * frame variables and source context, strips query strings, and truncates messages.
 * Error messages in Inkwise never contain text by rule; truncation limits the damage if one does.
 */
export function scrubEvent<T extends EventLike>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.query_string;
    delete event.request.cookies;
    if (event.request.url) event.request.url = event.request.url.split("?")[0]!;
  }
  delete event.extra;
  if (event.contexts) {
    for (const key of Object.keys(event.contexts)) {
      if (
        ![
          "os",
          "runtime",
          "browser",
          "device",
          "app",
          "trace",
          "cloud_resource",
        ].includes(key)
      )
        delete event.contexts[key];
    }
  }
  if (event.message) event.message = event.message.slice(0, MAX_MESSAGE);
  event.breadcrumbs = (event.breadcrumbs ?? [])
    .filter((b) => b.category !== "ui.input" && b.category !== "console")
    .map(({ category }) => ({ ...(category ? { category } : {}) }));
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = value.value.slice(0, MAX_MESSAGE);
    for (const frame of value.stacktrace?.frames ?? []) {
      delete frame.vars;
      delete frame.context_line;
      delete frame.pre_context;
      delete frame.post_context;
    }
  }
  return event;
}
