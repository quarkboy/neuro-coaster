import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";
import { getRepoRoot } from "../packages/orchestrator/src/config.ts";

async function main(): Promise<void> {
  const rootDir = getRepoRoot();
  const entry = path.join(rootDir, "packages/plugin/src/main.ts");
  const outFile = path.join(rootDir, "dist/plugin/neuro-coaster.js");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  await esbuild.build({
    entryPoints: [entry],
    outfile: outFile,
    bundle: true,
    format: "iife",
    target: "es2020",
    platform: "neutral",
    mainFields: ["module", "main"],
    sourcemap: false,
    minify: false,
  });

  // Sync into the local dev user-data plugin folder if it already exists.
  const devPluginDir = path.join(rootDir, "run/openrct2-user/plugin");
  if (fs.existsSync(devPluginDir)) {
    fs.copyFileSync(outFile, path.join(devPluginDir, "neuro-coaster.js"));
  }

  const bytes = fs.statSync(outFile).size;
  console.log(`Built ${path.relative(rootDir, outFile)} (${bytes} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
