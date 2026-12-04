import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import globals from "globals";
import tseslint from "typescript-eslint";
import noHardcodedStyle from "./eslint-rules/no-hardcoded-style.js";

const SOURCES = "**/*.{ts,tsx,mts,cts,js,mjs,cjs}";

// Only packages/ai may import a model provider SDK.
const modelSdkPattern = {
  group: ["@google/genai", "openai", "@anthropic-ai/*", "deepseek*"],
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
    // Everything outside the three groups below: packages/ai, scripts, prompts, eslint-rules,
    // root config files and any future package.
    files: [SOURCES],
    ignores: ["apps/**", "packages/core/**", "packages/db/**", "evals/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: dbPaths, patterns: dbPatterns },
      ],
    },
  },
  {
    files: [
      "apps/**/" + SOURCES,
      "packages/core/**/" + SOURCES,
      "evals/**/" + SOURCES,
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: dbPaths, patterns: [modelSdkPattern, ...dbPatterns] },
      ],
    },
  },
  {
    files: ["packages/db/**/" + SOURCES],
    rules: {
      "no-restricted-imports": ["error", { patterns: [modelSdkPattern] }],
    },
  },
  {
    files: ["apps/extension/src/**/*.ts"],
    languageOptions: { globals: { ...globals.browser, chrome: "readonly" } },
  },
]);
