/**
 * The only structured logger in Inkwise (design §10, Requirement 19.1). It cannot carry
 * document text: the message is a closed union, only allow-listed keys are written, and a
 * string value survives only if it looks like an id, an enum or a route. Errors are reduced
 * to `<type>:<code>`; their messages are never written.
 * Framework-free: no Node-only API, so it is safe in Node, the Edge runtime and the browser.
 */

export const LOG_MSGS = [
  "request",
  "sign_in",
  "sign_out",
  "signup_gate",
  "account_deleted",
  "ai_call",
  "budget_refused",
  "decrypt_failed",
  "keys_unavailable",
  "seed",
  "migrate",
  "job_failed",
  "perf",
] as const;
export type LogMsg = (typeof LOG_MSGS)[number];

export const LOG_FIELDS = [
  "request_id",
  "user_id",
  "document_id",
  "route",
  "model",
  "status",
  "code",
  "count",
  "duration_ms",
  "attempts",
  "env",
  "job",
  "table",
  "http_status",
  "prompt_version",
  "position",
] as const;
export type LogField = (typeof LOG_FIELDS)[number];
export type LogFields = Partial<Record<LogField, string | number | boolean>>;

/** Ids, enums and routes: no spaces, no newlines, at most 80 characters. */
export const SAFE_VALUE = /^[A-Za-z0-9_.:@+\-/]{0,80}$/;
export const DROPPED = "[dropped]";

// No `$`: the summary must itself match SAFE_VALUE (Property 23).
const ERROR_TYPE = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
const MSG_SET: ReadonlySet<string> = new Set(LOG_MSGS);

export interface Logger {
  info(msg: LogMsg, fields?: LogFields): void;
  /** `err` is reduced to `<type>:<code>` under the `error` key; its message is never kept. */
  error(msg: LogMsg, fields?: LogFields, err?: unknown): void;
}

/** `<type>:<code>` for an Error (code from an Inkwise error's `code`), else `unknown:unknown`. */
export function errorSummary(err: unknown): string {
  if (!(err instanceof Error)) return "unknown:unknown";
  return summarizeError(err.name, (err as { code?: unknown }).code);
}

/** The error class if it is a plain identifier, else `unknown`. Never carries text. */
export function safeErrorType(type: unknown): string {
  return typeof type === "string" && ERROR_TYPE.test(type) ? type : "unknown";
}

/**
 * `<type>:<code>` from a class name and a code, each kept only if it is a safe identifier.
 * Shared by the logger and Sentry's `scrubEvent` so both report errors the same way.
 */
export function summarizeError(name: unknown, code: unknown): string {
  const type = safeErrorType(name);
  const safeCode =
    typeof code === "string" &&
    code.length > 0 &&
    // `<type>:<code>` stays within SAFE_VALUE's 80 characters.
    code.length <= 80 - type.length - 1 &&
    SAFE_VALUE.test(code)
      ? code
      : "unknown";
  return `${type}:${safeCode}`;
}

function safeValue(value: unknown): string | number | boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : DROPPED;
  if (typeof value === "string")
    return SAFE_VALUE.test(value) ? value : DROPPED;
  if (value instanceof Error) return errorSummary(value);
  return DROPPED;
}

/** The record a call writes: allow-listed own keys only, each value made safe. */
export function toLogRecord(
  severity: "INFO" | "ERROR",
  msg: unknown,
  fields?: unknown,
): Record<string, string | number | boolean> {
  const record: Record<string, string | number | boolean> = {
    severity,
    msg: typeof msg === "string" && MSG_SET.has(msg) ? msg : DROPPED,
  };
  if (fields !== null && typeof fields === "object") {
    for (const key of LOG_FIELDS) {
      if (Object.hasOwn(fields, key)) {
        record[key] = safeValue((fields as Record<string, unknown>)[key]);
      }
    }
  }
  return record;
}

/**
 * One line to stdout. console.log rather than process.stdout.write so the module also runs
 * in the Edge runtime and the browser (sentry.edge.config.ts imports this barrel). The line
 * is already a safe JSON record; this file is exempt from the console lint rule.
 */
function stdoutSink(line: string): void {
  console.log(line);
}

export function createLogger(
  sink: (line: string) => void = stdoutSink,
): Logger {
  return {
    info(msg, fields) {
      sink(JSON.stringify(toLogRecord("INFO", msg, fields)));
    },
    error(msg, fields, err) {
      const record = toLogRecord("ERROR", msg, fields);
      if (err !== undefined) record.error = errorSummary(err);
      sink(JSON.stringify(record));
    },
  };
}
