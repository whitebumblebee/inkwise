import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import globals from "globals";
import tseslint from "typescript-eslint";
import noHardcodedStyle from "./eslint-rules/no-hardcoded-style.js";

export default defineConfig([
  globalIgnores([
    "**/node_modules/**",
    "**/.next/**",
    "**/dist/**",
    "**/e2e/.results/**",
    "**/next-env.d.ts",
    "packages/db/drizzle/**",
    "evals/.cache/**",
    "docs/**",
    "docs_internal/**",
  ]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-non-null-assertion": "off",
      // Never log document text: console is allowed only for structured, text-free lines.
      "no-console": "off",
    },
  },
  // Next.js rules for the web app only.
  ...nextVitals.map((c) => ({ ...c, files: ["apps/web/**/*.{ts,tsx}"] })),
  ...nextTs.map((c) => ({ ...c, files: ["apps/web/**/*.{ts,tsx}"] })),
  {
    settings: { next: { rootDir: "apps/web/" } },
  },
  // Design tokens only, in UI code (ui steering).
  {
    files: ["apps/web/src/**/*.{ts,tsx}", "apps/extension/src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "**/*.spec.ts"],
    plugins: { inkwise: { rules: { "no-hardcoded-style": noHardcodedStyle } } },
    rules: { "inkwise/no-hardcoded-style": "error" },
  },
  // Only packages/ai may import a model provider SDK (structure steering).
  {
    files: ["apps/**/*.{ts,tsx}", "packages/core/**/*.ts", "packages/db/**/*.ts", "evals/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@google/genai", "openai", "@anthropic-ai/*", "deepseek*"], message: "Model calls go through @inkwise/ai (the gateway)." },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/extension/src/**/*.ts"],
    languageOptions: { globals: { ...globals.browser, chrome: "readonly" } },
  },
]);
