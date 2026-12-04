import { existsSync } from "node:fs";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const repoRoot = new URL("../..", import.meta.url).pathname;
const rootEnvLocal = new URL("../../.env.local", import.meta.url).pathname;
if (process.env.NODE_ENV !== "production" && existsSync(rootEnvLocal)) {
  process.loadEnvFile(rootEnvLocal);
}

const config: NextConfig = {
  // Standalone output for the Cloud Run container (apps/web/Dockerfile).
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  // Internal packages ship TypeScript source; src/server/ai.ts imports ai and db.
  transpilePackages: ["@inkwise/core", "@inkwise/ai", "@inkwise/db"],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default withSentryConfig(config, {
  org: "self-bbt",
  project: "inkwise",
  // Set SENTRY_AUTH_TOKEN in CI/Cloud Build to upload production source maps (no-op when unset).
  ...(process.env.SENTRY_AUTH_TOKEN
    ? { authToken: process.env.SENTRY_AUTH_TOKEN }
    : {}),
  widenClientFileUpload: true,
  silent: !process.env.CI,
});
