// Auth.js endpoints (/api/auth/*). Thin: the config lives in src/server/auth/config.ts.
// authjs.dev/getting-started/installation: an App Router route handler re-exporting handlers.
import { handlers } from "@/server/auth/config";

export const { GET, POST } = handlers;
