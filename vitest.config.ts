import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // `server-only` throws unless resolved with the `react-server` condition, which only
      // Next's server bundler sets. Tests run server code in Node, so point it at the
      // package's own `react-server` entry (an empty module) instead.
      "server-only": fileURLToPath(
        new URL(
          "./apps/web/node_modules/server-only/empty.js",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "apps/*/src/**/*.test.ts",
      "evals/src/**/*.test.ts",
      "prompts/**/*.test.ts",
      "scripts/**/*.test.ts",
      "eslint-rules/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "apps/web/e2e/**"],
    environment: "node",
    server: {
      deps: {
        // next-auth imports "next/server" and "next/headers" without the ".js" extension.
        // Next's bundler resolves them; Node's ESM loader doesn't, so Vite transforms
        // next-auth (and its @auth/core) itself instead of handing them to Node.
        inline: ["next-auth", "@auth/core"],
      },
    },
  },
});
