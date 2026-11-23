import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` writes additive SQL migrations to drizzle/. Never edit one after it ran.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
