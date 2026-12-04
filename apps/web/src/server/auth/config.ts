import "server-only";
import NextAuth, { type NextAuthConfig, type NextAuthResult } from "next-auth";
import type { Provider } from "next-auth/providers";
import Google from "next-auth/providers/google";
import { createLogger, safeErrorType } from "@inkwise/core/observability";
import type { AuthRepo } from "@inkwise/db";
import { getAuthRepo, inkwiseAdapter } from "./adapter.ts";
import { addUserId, safeRedirect } from "./callbacks.ts";
import { magicLinkProvider } from "./email.ts";
import { googleVerifiedEmailOnly } from "./google.ts";

/**
 * Inkwise's Auth.js v5 config (design §3; Requirements 1.1, 1.2, 1.5, 2.5). Docs checked:
 * authjs.dev/getting-started/installation (Next.js route handler and proxy),
 * authjs.dev/getting-started/migrating-to-v5 (AUTH_* env inference),
 * authjs.dev/getting-started/deployment (trustHost), authjs.dev/reference/core
 * (session, cookies, callbacks), authjs.dev/reference/core/providers
 * (allowDangerousEmailAccountLinking), authjs.dev/getting-started/providers/google.
 *
 * - `AUTH_SECRET`, `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` are read by Auth.js itself
 *   (`setEnvDefaults`); none is read or kept here.
 * - With the adapter, sessions are database sessions: the cookie holds only the token, and
 *   the repo stores its sha256.
 * - Cookies: Auth.js sets the session cookie `HttpOnly; SameSite=Lax`, and `Secure` with the
 *   `__Secure-` prefix when `useSecureCookies` is true (default: the request URL is https).
 *   Staging and production force it on, so a container that sees plain HTTP behind Cloud
 *   Run's TLS still marks the cookie Secure (Requirement 2.5).
 */

type EnvVars = Record<string, string | undefined>;

export interface AuthDeps {
  env: EnvVars;
  /** Built lazily on first use; see createAuthRepoLoader. */
  getRepo: () => Promise<AuthRepo>;
}

const DEPLOYED = new Set(["staging", "production"]);
const log = createLogger();

/**
 * The magic-link provider (task 15.2, see email.ts): Resend with `maxAge: 15 * 60`, sender
 * from AUTH_EMAIL_FROM, key from AUTH_RESEND_KEY, or the mail sink when
 * AUTH_EMAIL_TRANSPORT=sink. Throws MailSinkRefused at startup for the sink outside
 * local/test.
 */
export function emailProviders(env: EnvVars): Provider[] {
  return [magicLinkProvider(env)];
}

export function authConfig(deps: AuthDeps): NextAuthConfig {
  return {
    // Cloud Run terminates TLS and forwards X-Forwarded-Host/Proto.
    trustHost: true,
    adapter: inkwiseAdapter(deps.getRepo),
    session: {
      strategy: "database",
      maxAge: 30 * 24 * 3600,
      updateAge: 24 * 3600,
    },
    // Unset elsewhere: Auth.js then decides by the request protocol (local http: not Secure).
    ...(DEPLOYED.has(deps.env.INKWISE_ENV ?? "")
      ? { useSecureCookies: true }
      : {}),
    pages: {
      signIn: "/sign-in",
      verifyRequest: "/sign-in/check-email",
      error: "/sign-in",
    },
    providers: [
      Google({ allowDangerousEmailAccountLinking: true }),
      ...emailProviders(deps.env),
    ],
    callbacks: {
      signIn: googleVerifiedEmailOnly,
      redirect: safeRedirect,
      session: addUserId,
    },
    // Auth.js's default logger prints errors with their causes and debug metadata, which
    // can hold an email address. Only the error type reaches the logs (Requirement 19.1).
    logger: {
      error(error) {
        const type = (error as { type?: unknown }).type ?? error.name;
        log.error("sign_in", { code: safeErrorType(type) });
      },
      warn(code) {
        // Warning codes are fixed identifiers ("debug-enabled"); the logger drops anything else.
        log.info("sign_in", { code });
      },
      debug() {},
    },
  };
}

export function createAuth(deps: AuthDeps): NextAuthResult {
  return NextAuth(authConfig(deps));
}

export const { handlers, auth, signIn, signOut }: NextAuthResult = createAuth({
  env: process.env,
  getRepo: getAuthRepo,
});
