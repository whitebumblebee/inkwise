import type { NextConfig } from "next";

const config: NextConfig = {
  // Standalone output for the Cloud Run container (apps/web/Dockerfile).
  output: "standalone",
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
  transpilePackages: ["@inkwise/core"],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
