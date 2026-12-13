/** Compare the patched game source with the widget registry, including windows without a motor binding. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { WINDOW_SPECS } from "../packages/orchestrator/src/motor/controls.ts";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "vendor/openrct2-src");
const ui = path.join(src, "src/openrct2-ui");
const read = (file: string) => fs.readFileSync(file, "utf8");
const pin = read(path.join(root, "openrct2/PIN.txt")).trim();
const tag = execFileSync("git", ["-C", src, "describe", "--tags", "--exact-match"], { encoding: "utf8" }).trim();
assert.equal(tag, pin);
const native = read(path.join(ui, "scripting/NeuroMotor.cpp"));
const tables = new Map<string, string>();
for (const [, kind, fn] of native.matchAll(/\{ "(\w+)", WindowClass::\w+, Windows::NeuroMotor(\w+)Widgets \}/g))
  tables.set(fn!, kind!);

const tracePath = path.join(root, "docs/motor-clicks.json");
const cases = ["build", "cleanup", "courses", "draft", "finance", "grounds", "guest", "land", "maintenance", "path", "patrol", "scenery", "service", "tunnel"];
type Clicks = Record<string, string[]>;
function record(): Clicks {
  const sets = new Map(cases.map((name) => [name, new Set<string>()]));
  for (const line of read(path.join(root, "run/widget-trace.jsonl")).trim().split("\n")) {
    const [name, kind, key] = JSON.parse(line) as [string, string, string];
    const set = sets.get(name);
    assert.ok(set, name);
    set.add(kind + "." + key);
  }
  return Object.fromEntries([...sets].map(([name, keys]) => [name, [...keys].sort()]));
}
const recording = process.argv.includes("--record");
assert.ok(!recording || !process.argv.includes("--check"), "Choose either --record or --check");
const traces: Clicks = recording ? record() : JSON.parse(read(tracePath));
assert.deepEqual(Object.keys(traces).sort(), cases);
for (const name of cases) assert.ok(traces[name]?.length, "Missing gesture sample for " + name);
const seen = new Set(Object.values(traces).flat());
const registry = new Set(WINDOW_SPECS.flatMap((w) => w.controls.map((c) => w.kind + "." + c.key)));
for (const key of seen) assert.ok(registry.has(key), "Unknown click " + key);

type Binding = { kind: string; key: string; index: string };
function bindings(name: string, source: string, ids: string[]): Binding[] {
  if (name === "MazeConstruction") {
    const track = read(path.join(ui, "windows/RideConstruction.cpp"));
    const body = track.split("mazeKeys[] = {")[1]!.split("return mazeKeys;")[0]!;
    const byNumber = new Map<number, string>();
    let next = 0;
    for (const [, index, value] of source
      .split("enum WindowMazeConstructionWidgetIdx")[1]!
      .split("};")[0]!
      .matchAll(/(WIDX_\w+)(?:\s*=\s*(\d+))?/g)) {
      if (value) next = Number(value);
      byNumber.set(next++, index!);
    }
    return [...body.matchAll(/\{ "(\w+)", (\d+),/g)].map((m) => ({
      kind: "ride_construction",
      key: m[1]!,
      index: byNumber.get(Number(m[2]))!,
    }));
  }
  // These two tables use numeric offsets. Sign and Banner share a class but have different remove buttons.
  if (["PatrolArea", "Sign", "Banner"].includes(name)) {
    const patrol = name === "PatrolArea";
    const fn = patrol ? "PatrolArea" : "Sign";
    const body = native.split(" " + fn + "Widgets()")[1]!.split("return keys;")[0]!;

    return [...body.matchAll(/\{ "(\w+)", (\d+),/g)]
      .filter((m) => name === "Sign" ? m[1] !== "remove_banner" && m[1] !== "no_entry" : m[1] !== "remove_sign")
      .map((m) => ({ kind: patrol ? "patrol_area" : "sign", key: m[1]!, index: ids[Number(m[2])]! }));
  }
  // Both prompts use the same class and widget offsets.
  if (name === "RefurbishRidePrompt")
    return ["close", "confirm", "cancel"].map((key, i) => ({ kind: "ride_prompt", key, index: ids[i + 2]! }));
  const header = /NeuroMotor(\w+)Widgets\(\)/.exec(source);
  if (!header) return [];
  const kind = tables.get(header[1]!);
  assert.ok(kind, name);
  return [...source.slice(header.index).matchAll(/\{ "(\w+)", (WIDX_\w+),/g)].map((m) => ({
    kind,
    key: m[1]!,
    index: m[2]!,
  }));
}

function scan(file: string) {
  const name = path.basename(file, ".cpp");
  const source = read(path.join(ui, "windows", file)).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  const enums = [...source.matchAll(/\benum\b[^;{}]*\{([^{}]*)\}/g)].map((m) => m[1]!).join("\n");
  const ids = [...new Set(enums.match(/\bWIDX_\w+/g) ?? [])];
  const menus = [...new Set(enums.match(/\bDDIDX_\w+/g) ?? [])];
  const links = bindings(name, source, ids);
  for (const link of links) {
    assert.ok(ids.includes(link.index), name + " " + link.key + " missing " + link.index);
    assert.ok(registry.has(link.kind + "." + link.key), name + " " + link.key);
  }
  const references = new Set(source.match(/\b(?:WIDX|DDIDX)_\w+/g) ?? []);
  for (const id of references) assert.ok(ids.includes(id) || menus.includes(id), name + " unparsed " + id);
  const mapped = new Set(links.map((l) => l.index));
  return { name, ids, menus, links, mapped };
}
const windows = fs
  .readdirSync(path.join(ui, "windows"))
  .filter((f) => f.endsWith(".cpp"))
  .sort()
  .map(scan);
const bindingsByKey = windows.flatMap((w) => w.links.map((l) => l.kind + "." + l.key));
const bound = new Set(bindingsByKey);
const sharedKeys = new Set(bindingsByKey.filter((id, i) => bindingsByKey.indexOf(id) !== i));
assert.deepEqual(
  [...registry].filter((key) => !bound.has(key)),
  [],
);
const count = (f: (w: (typeof windows)[number]) => number) => windows.reduce((sum, w) => sum + f(w), 0);
const lines = [
  "# Native UI inventory",
  "",
  "Generated by `npm run audit:ui` for OpenRCT2 " +
    pin +
    ". See the [workflow and gap review](ui-sweep.md) and [control descriptions](window-audit.md).",
  "",
  "The scan found " +
    windows.length +
    " window source files, " +
    count((w) => w.ids.length) +
    " distinct widget names within files and " +
    count((w) => w.menus.length) +
    " named menu entries. " +
    count((w) => Number(w.links.length > 0)) +
    " files have bindings for " +
    count((w) => w.mapped.size) +
    " widget names across " +
    WINDOW_SPECS.length +
    " motor window kinds and " +
    bound.size +
    " unique motor keys. " +
    "The " + cases.length + " graphical exercises recorded " +
    seen.size +
    " distinct named clicks.",
  "",
  "Each section uses the filename under `src/openrct2-ui/windows/`. Names omit the `WIDX_` or `DDIDX_` prefix. Counts include frames, labels, aliases and conditional pages. A missing key can still be reached by a list, dropdown, world tool or direct command. Dynamic rows and generated tabs are outside these counts.",
  "",
  "The gesture column lists successful `clickWidget` calls by exercise. A dash means no such call was recorded. Hover followed by a separate press, drags, direct commands and coordinate clicks do not register here. Shared keys (such as prompt confirmation and the construction close box) identify the window class only. The last column shows declared SDK or automatic use, which may depend on the selected page or game state.",
  "",
  "| Source | Widget names | With key | Without key | Menu names |",
  "| --- | ---: | ---: | ---: | ---: |",
];
for (const w of windows)
  lines.push(
    `| [${w.name}](#${w.name.toLowerCase()}) | ${w.ids.length} | ${w.mapped.size} | ${w.ids.length - w.mapped.size} | ${w.menus.length} |`,
  );
const names = (ids: string[]) => ids.map((id) => "`" + id.slice(id.indexOf("_") + 1) + "`").join(", ");
for (const { name, ids, menus, links, mapped } of windows) {
  lines.push("", "## " + name, "");
  if (links.length) {
    lines.push("| Native | Motor | Gesture recorded | Declared use |", "| --- | --- | --- | --- |");
    for (const { kind, key, index } of links) {
      const id = kind + "." + key;
      const spec = WINDOW_SPECS.find((w) => w.kind === kind)!.controls.find((c) => c.key === key)!;
      const use = spec.sdk;
      const observed = cases.filter((c) => traces[c]!.includes(id));
      const gesture = observed.length ? (sharedKeys.has(id) ? "Shared key · " : "") + observed.join(", ") : "—";
      const uses = [use, spec.auto].filter(Boolean).join(" · ").replaceAll("|", "\\|");
      lines.push(`| ${names([index])} | \`${id}\` | ${gesture} | ${uses || "—"} |`);
    }
    lines.push("");
  }
  if (!ids.length) lines.push("No named widget indices in this file.");
  if (ids.length > mapped.size) lines.push("Without a dedicated key · " + names(ids.filter((i) => !mapped.has(i))));
  if (menus.length) lines.push("", "Menu entries · " + names(menus));
}
const output = path.join(root, "docs/ui-inventory.md");
const report = lines.join("\n").trimEnd() + "\n";
if (process.argv.includes("--check")) assert.ok(read(output) === report, "Run npm run audit:ui");
else {
  if (recording) fs.writeFileSync(tracePath, JSON.stringify(traces, null, 2) + "\n");
  fs.writeFileSync(output, report);
}
console.log(lines[4]);
