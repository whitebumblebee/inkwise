/**
 * Shared Sentry options for every Inkwise runtime (web server, web client, sync, jobs).
 * Sentry SDK v11 collects HTTP bodies, GenAI inputs/outputs, database query data and
 * stack-frame local variables by default (MIGRATION.md, "sendDefaultPii is replaced by
 * dataCollection"). Any of those can contain a writer's draft, so every category is off.
 * No Sentry import here, so this stays framework-free and testable.
 */
import { safeErrorType, summarizeError } from "./logger.ts";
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
      type?: string;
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

/** The part of Sentry's `EventHint` the scrubber reads. */
export interface EventHintLike {
  originalException?: unknown;
}

const MAX_MESSAGE = 200;
const MAX_CAUSES = 5; // Sentry linkedErrors' default limit.

/** The captured error followed by its `cause` chain, as Sentry's linkedErrors walks it. */
function causeChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = err;
  while (
    current instanceof Error &&
    chain.length <= MAX_CAUSES &&
    !chain.includes(current)
  ) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

/**
 * Last line of defence in beforeSend: drops request bodies, breadcrumb payloads, extras,
 * frame variables and source context, strips query strings, and truncates `message`
 * (only literal messages are captured, e.g. "usage_event write failed").
 * Every exception message is replaced by `<type>:<code>` (Requirement 19.2), the same
 * summary the logger writes; the code comes from the original error in `hint`, so pass the
 * hint through: `beforeSend: (event, hint) => scrubEvent(event, hint)`. Without it the
 * code is `unknown`.
 */
export function scrubEvent<T extends EventLike>(
  event: T,
  hint?: EventHintLike,
): T {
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
  // linkedErrors puts the root cause first and the captured error last, so the chain
  // (captured error first) pairs with the values from the end. A pairing is used only when
  // the class names agree; otherwise the code is `unknown`.
  const values = event.exception?.values ?? [];
  const chain = causeChain(hint?.originalException);
  values.forEach((value, i) => {
    const err = chain[values.length - 1 - i];
    const code =
      err instanceof Error && err.name === value.type
        ? (err as { code?: unknown }).code
        : undefined;
    value.type = safeErrorType(value.type);
    value.value = summarizeError(value.type, code);
  });
  for (const value of values) {
    for (const frame of value.stacktrace?.frames ?? []) {
      delete frame.vars;
      delete frame.context_line;
      delete frame.pre_context;
      delete frame.post_context;
    }
  }
  return event;
}
