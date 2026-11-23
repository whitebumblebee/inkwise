// Bundles a Node entry point into dist/. Used by apps/sync, apps/jobs and the migrate job.
// Workspace packages (@inkwise/*) are TypeScript source, so they are bundled in;
// npm dependencies stay external and are installed in the image with `pnpm deploy`.
// Usage: node scripts/build-node-service.mjs [entry=src/main.ts] [outfile=dist/main.js]
import { build } from "esbuild";

const [entry = "src/main.ts", outfile = "dist/main.js"] = process.argv.slice(2);
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  plugins: [
    {
      name: "external-npm",
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith("@inkwise/") || args.path.startsWith("node:")
            ? undefined
            : { path: args.path, external: true },
        );
      },
    },
  ],
});
console.log(`built ${outfile}`);
