import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import globals from "globals";
import tseslint from "typescript-eslint";
import noHardcodedStyle from "./eslint-rules/no-hardcoded-style.js";

const SOURCES = "**/*.{ts,tsx,mts,cts,js,mjs,cjs}";

// Only packages/ai may import a model provider SDK (Requirement 13.1): Gemini (current and
// legacy SDKs, Vertex), OpenAI, Anthropic, and any DeepSeek package (no official SDK; the
// adapters the design allows would use one of these names). Subpaths match too.
const modelSdkPattern = {
  group: [
    "@google/genai",
    "@google/generative-ai",
    "@google-cloud/vertexai",
    "openai",
    "@anthropic-ai/*",
    "deepseek*",
    "@deepseek*/*",
  ],
  message: "Model calls go through @inkwise/ai (the gateway).",
};

// Only packages/db may build queries (Requirement 6.8): no Drizzle and no table definitions
// outside it. Apps reach data through the repositories exported by @inkwise/db.
const DB_MESSAGE =
  "Queries live in packages/db/src/repo; use db.forUser(userId) from @inkwise/db.";
const dbPatterns = [
  { regex: "^drizzle-orm(/.*)?$", message: DB_MESSAGE },
  { regex: "^@inkwise/db/(schema|src)(/.*)?$", message: DB_MESSAGE },
  { regex: "(^|/)packages/db/src(/.*)?$", message: DB_MESSAGE },
];
const dbPaths = [
  { name: "@inkwise/db", importNames: ["schema"], message: DB_MESSAGE },
];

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
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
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
  // Import boundaries (structure steering). In flat config a later `no-restricted-imports`
  // replaces an earlier one for the same file, so the blocks below never overlap: each file
  // gets exactly one block holding every restriction that applies to it.
  {
    // Everything except the two packages below: apps, packages/core, evals, scripts, prompts,
    // eslint-rules, root config files and any future package. No model SDK, no queries.
    files: [SOURCES],
    ignores: ["packages/ai/**", "packages/db/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: dbPaths, patterns: [modelSdkPattern, ...dbPatterns] },
      ],
    },
  },
  {
    // The gateway: the only place a model SDK may be imported (13.1). No queries.
    files: ["packages/ai/**/" + SOURCES],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: dbPaths, patterns: dbPatterns },
      ],
    },
  },
  {
    files: ["packages/db/**/" + SOURCES],
    rules: {
      "no-restricted-imports": ["error", { patterns: [modelSdkPattern] }],
    },
  },
  // Text-free logging (Requirement 19.1). console.* may take only a literal first argument;
  // anything structured goes through createLogger from @inkwise/core/observability. This is
  // the only `no-restricted-syntax` block, so it overrides nothing. CLI files print
  // operator-facing lines with no document text and are exempt by name.
  {
    files: ["apps/*/src/**/" + SOURCES, "packages/*/src/**/" + SOURCES],
    ignores: [
      "packages/core/src/observability/logger.ts",
      "packages/db/src/seed/cli.ts",
      "packages/db/src/migrate.ts",
      "packages/db/src/registry-sync-cli.ts",
      "packages/db/src/usage-summary-cli.ts",
      "packages/db/src/docs.ts",
      "packages/ai/src/prompts/lock-cli.ts",
      "packages/core/src/rubric/lock-cli.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.object.name='console'][arguments.0.type!='Literal']",
          message:
            "console.* takes a literal message only. Use createLogger() from @inkwise/core/observability for fields; never log document text.",
        },
      ],
    },
  },
  {
    files: ["apps/extension/src/**/*.ts"],
    languageOptions: { globals: { ...globals.browser, chrome: "readonly" } },
  },
]);
