import "server-only";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Resend from "next-auth/providers/resend";
import type { EmailConfig } from "next-auth/providers";
import { MAGIC_LINK_TTL_SECONDS } from "@inkwise/core/auth";
import { createLogger } from "@inkwise/core/observability";

/**
 * Magic-link email (design §3 "Sign-in screens"; Requirements 1.3, 1.11).
 *
 * Docs checked:
 * - authjs.dev/getting-started/providers/resend and the installed provider source
 *   (@auth/core 0.41.3 `providers/resend.js`, `lib/actions/signin/send-token.js`):
 *   `sendVerificationRequest({ identifier, url, token, expires, provider, theme, request })`,
 *   `provider.from`, `provider.apiKey` (also inferred from `AUTH_RESEND_KEY`), `maxAge`
 *   in seconds; a throw makes Auth.js redirect with `error=EmailSignin`.
 * - resend.com/docs/api-reference/emails/send-email: `POST https://api.resend.com/emails`,
 *   `Authorization: Bearer <key>`, JSON `{ from, to, subject, html, text }`.
 * - resend.com/docs/dashboard/emails/idempotency-keys: `Idempotency-Key` header, up to 256
 *   characters, kept 24 h; a repeat returns the first response without sending again.
 * - resend.com/docs/api-reference/rate-limit: 429 on rate limit or quota, `retry-after`.
 *
 * Nothing here logs or throws the address, the link, the token or the key: logs carry a
 * fixed code and the HTTP status; errors carry a fixed message and `resend_<status>`.
 */

type EnvVars = Record<string, string | undefined>;

export const RESEND_EMAILS_URL = "https://api.resend.com/emails";
/** Next runs with apps/web as its working directory (`pnpm --filter @inkwise/web dev`). */
export const DEFAULT_SINK_DIR = join(process.cwd(), "e2e", ".mail");
const SINK_ENVS = new Set(["local", "test"]);
const MAX_RETRY_WAIT_MS = 2000;

export type MailTransport = "resend" | "sink";

/** The sink or an unknown transport was configured where it isn't allowed. Thrown at startup. */
export class MailSinkRefused extends Error {
  override readonly name = "MailSinkRefused";
  readonly code: string;
  constructor(code: "sink_not_allowed" | "unknown_transport") {
    super(
      code === "sink_not_allowed"
        ? "AUTH_EMAIL_TRANSPORT=sink is allowed only when INKWISE_ENV is local or test"
        : "AUTH_EMAIL_TRANSPORT must be sink or resend",
    );
    this.code = code;
  }
}

/** Resend did not accept the email. Auth.js turns this into `error=EmailSignin`. */
export class MagicLinkSendFailed extends Error {
  override readonly name = "MagicLinkSendFailed";
  readonly code: string;
  constructor(code: string) {
    super(`The magic-link email was not accepted (${code})`);
    this.code = code;
  }
}

/** Which transport this environment uses. Unset means resend. */
export function mailTransport(env: EnvVars): MailTransport {
  const value = env.AUTH_EMAIL_TRANSPORT ?? "resend";
  if (value === "resend") return "resend";
  if (value !== "sink") throw new MailSinkRefused("unknown_transport");
  if (!SINK_ENVS.has(env.INKWISE_ENV ?? "")) throw new MailSinkRefused("sink_not_allowed");
  return "sink";
}

/** The part of Auth.js's `sendVerificationRequest` params this module reads. */
export interface MagicLinkParams {
  identifier: string;
  url: string;
  token: string;
  expires: Date;
  provider: { apiKey?: string; from?: string };
}

export interface SendOptions {
  endpoint?: string;
  /** Wait before the single retry when Resend sends no `retry-after`. */
  retryDelayMs?: number;
  logSink?: (line: string) => void;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const TTL_MINUTES = MAGIC_LINK_TTL_SECONDS / 60;
const SUBJECT = "Your Inkwise sign-in link";

function text(url: string): string {
  return [
    "Here is your link to sign in to Inkwise:",
    "",
    url,
    "",
    `It works once and expires in ${TTL_MINUTES} minutes.`,
    "If you didn't ask for it, you can ignore this email. Nobody can sign in without the link.",
  ].join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Plain markup: no images, no remote assets, no tracking. */
function html(url: string): string {
  const href = escapeHtml(url);
  return [
    "<!doctype html>",
    '<html lang="en"><body>',
    "<p>Here is your link to sign in to Inkwise:</p>",
    `<p><a href="${href}">Sign in to Inkwise</a></p>`,
    `<p>It works once and expires in ${TTL_MINUTES} minutes.</p>`,
    "<p>If you didn't ask for it, you can ignore this email. Nobody can sign in without the link.</p>",
    `<p>If the button doesn't work, paste this into your browser:<br>${href}</p>`,
    "</body></html>",
  ].join("");
}

const retryable = (status: number) => status === 429 || status >= 500;

function retryWaitMs(res: Response | undefined, fallback: number): number {
  const seconds = Number(res?.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1000, MAX_RETRY_WAIT_MS)
    : fallback;
}

/**
 * Sends one magic link through Resend's REST API. Retries once on 429, 5xx or a network
 * failure with the same `Idempotency-Key`, so a retry after a lost response can't send a
 * second email; then throws MagicLinkSendFailed.
 */
export async function sendMagicLink(
  params: MagicLinkParams,
  opts: SendOptions = {},
): Promise<void> {
  const log = createLogger(opts.logSink);
  const apiKey = params.provider.apiKey;
  if (!apiKey) {
    log.error("sign_in", { code: "magic_link_missing_key" });
    throw new MagicLinkSendFailed("missing_key");
  }
  const request: RequestInit = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `magic-link/${sha256(params.token)}`,
    },
    body: JSON.stringify({
      from: params.provider.from,
      to: params.identifier,
      subject: SUBJECT,
      html: html(params.url),
      text: text(params.url),
    }),
  };
  const endpoint = opts.endpoint ?? RESEND_EMAILS_URL;

  for (let attempt = 1; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await fetch(endpoint, request);
    } catch {
      // A network failure: the error text may name the endpoint only, but it is not kept.
      res = undefined;
    }
    // The body is never read into an error or a log: Resend's messages can quote the address.
    await res?.body?.cancel();
    const status = res?.status ?? 0;
    if (res?.ok) {
      log.info("sign_in", { code: "magic_link_sent", http_status: status });
      return;
    }
    const canRetry = res === undefined || retryable(status);
    if (attempt === 1 && canRetry) {
      log.error("sign_in", { code: "magic_link_retry", http_status: status });
      await new Promise((r) => setTimeout(r, retryWaitMs(res, opts.retryDelayMs ?? 500)));
      continue;
    }
    log.error("sign_in", { code: "magic_link_failed", http_status: status });
    throw new MagicLinkSendFailed(res === undefined ? "network" : `resend_${status}`);
  }
}

/**
 * The local and test transport: writes `{ to, url, expires }` to
 * `<dir>/<sha256(lower-cased email)>.json` for Playwright to read. The newest link wins.
 */
export async function writeToSink(
  params: Pick<MagicLinkParams, "identifier" | "url" | "expires">,
  dir: string = DEFAULT_SINK_DIR,
): Promise<void> {
  const to = params.identifier.toLowerCase();
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${sha256(to)}.json`),
    JSON.stringify({ to, url: params.url, expires: params.expires.toISOString() }),
  );
}

/**
 * The Auth.js Resend provider with Inkwise's sender. Building it reads no secret, so
 * `next build` needs no key; the key is checked only when a link is sent. The transport is
 * decided here, at startup, so the sink on staging or production stops the app.
 */
export function magicLinkProvider(
  env: EnvVars,
  opts: { sinkDir?: string } = {},
): EmailConfig {
  const transport = mailTransport(env);
  const send: EmailConfig["sendVerificationRequest"] =
    transport === "sink"
      ? (params) => writeToSink(params, opts.sinkDir)
      : (params) => sendMagicLink(params);
  return Resend({
    ...(env.AUTH_EMAIL_FROM ? { from: env.AUTH_EMAIL_FROM } : {}),
    ...(env.AUTH_RESEND_KEY ? { apiKey: env.AUTH_RESEND_KEY } : {}),
    maxAge: MAGIC_LINK_TTL_SECONDS,
    sendVerificationRequest: send,
  });
}
