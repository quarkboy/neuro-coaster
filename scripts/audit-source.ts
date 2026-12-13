/** Report review candidates, without imposing arbitrary file or function size limits. */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const project = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
const plugin = ts.readConfigFile(path.join(root, "tsconfig.plugin.json"), ts.sys.readFile);
const files = new Set([project, plugin].flatMap(config => {
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  return ts.parseJsonConfigFileContent(config.config, ts.sys, root).fileNames.filter(f => !f.endsWith(".d.ts"));
}));

type Entry = { lines: number; location: string };
const modules: Entry[] = [];
const functions: Entry[] = [];
const bodies = new Map<string, string[]>();
for (const file of files) {
  const name = path.relative(root, file).split(path.sep).join("/");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const line = (offset: number) => source.getLineAndCharacterOfPosition(offset).line + 1;
  modules.push({ location: name, lines: line(Math.max(0, source.end - 1)) });
  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node) && "body" in node && node.body) {
      const start = line(node.getStart(source));
      const label = node.name?.getText(source) ??
        (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)
          ? node.parent.name.getText(source) : "anonymous");
      const location = `${name}:${start} ${label}`;
      functions.push({ location, lines: line(node.end) - start + 1 });
      const body = node.body.getText(source);
      if (body.length >= 150) {
        const group = bodies.get(body) ?? [];
        group.push(location);
        bodies.set(body, group);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function largest(title: string, entries: Entry[]) {
  console.log("\n" + title);
  const production = entries.filter(entry => entry.location.startsWith("packages/"));
  for (const { lines, location } of production.sort((a, b) => b.lines - a.lines).slice(0, 15)) {
    console.log(String(lines).padStart(5), location);
  }
}
console.log(`Surveyed ${files.size} TypeScript files and ${functions.length} function bodies.`);
largest("Largest package files", modules);
largest("Largest package functions including nested code and literals", functions);
console.log("\nExact duplicate bodies of at least 150 characters across all projects");
for (const group of bodies.values()) {
  if (group.length > 1) console.log(group.join(" / "));
}
