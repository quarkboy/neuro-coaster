import { build } from "esbuild";
import path from "node:path";

const out = process.argv[2];
if (!out) throw new Error("Pass the staging directory");
await build({
  entryPoints: ["packages/orchestrator/src/cli.ts"],
  outfile: path.join(out, "app/cli.mjs"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  define: { NC_PORTABLE: "true" },
  // ws is CommonJS and loads built-in Node modules at runtime.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  external: ["bufferutil", "utf-8-validate"],
});
