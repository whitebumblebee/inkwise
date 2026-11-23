import { defineConfig } from "vitest/config";

export default defineConfig({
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
  },
});
