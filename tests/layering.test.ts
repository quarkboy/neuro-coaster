import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * The orchestrator's folders form layers: a folder may import from folders
 * below it and from its own row, never from above. Listed lowest first.
 * Files directly in `src/` are either shared basics (`config.ts`, `runtime-layout.ts`,
 * `errors.ts`, `settings.ts`) or the entry point (`cli.ts`).
 */
const LAYERS: ReadonlyArray<readonly string[]> = [
  ["config.ts", "runtime-layout.ts", "game-files.ts", "launch-settings.ts", "errors.ts", "settings.ts"],
  ["bridge", "neuro"],
  ["world"],
  ["solver"],
  ["stage"],
  ["coaster", "motor"],
  ["director"],
  ["console", "session"],
  ["bench", "setup"],
  ["cli.ts"],
];

const SRC = path.resolve(import.meta.dirname, "../packages/orchestrator/src");

function layerOf(file: string): number {
  const top = path.relative(SRC, file).split(path.sep)[0]!;
  const layer = LAYERS.findIndex((row) => row.includes(top));
  assert.notEqual(layer, -1, `${top} is not in LAYERS; give it a place in tests/layering.test.ts`);
  return layer;
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

test("orchestrator folders only import from their own layer or below", () => {
  const violations: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const from = layerOf(file);
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:from|import\()\s*"(\.[^"]+)"/g)) {
      const target = path.resolve(path.dirname(file), match[1]!);
      if (layerOf(target) > from) {
        violations.push(`${path.relative(SRC, file)} imports ${path.relative(SRC, target)}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
