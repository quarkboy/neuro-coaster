/** Offline checks for documentation that mirrors versioned source or generated tables. */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { PROTOCOL_VERSION } from "@neuro-coaster/protocol";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.resolve(root, file), "utf8");
const errors: string[] = [];
const protocol = read("docs/protocol.md");
const integration = read("docs/neuro-integration.md");
const ipc = "packages/protocol/src/ipc.ts";
const source = ts.createSourceFile(ipc, read(ipc), ts.ScriptTarget.Latest, true);
const names: string[] = [];
for (const statement of source.statements) {
  if (!ts.isInterfaceDeclaration(statement) || !["IpcMethodMap", "IpcEventMap"].includes(statement.name.text)) continue;
  for (const member of statement.members) names.push(member.name!.getText(source));
}
if (!protocol.startsWith(`# Neuro-Coaster IPC Protocol (v${PROTOCOL_VERSION})\n`) ||
    [...protocol.matchAll(/"v":\s*(\d+)/g)].some(m => Number(m[1]) !== PROTOCOL_VERSION)) {
  errors.push("docs/protocol.md has an outdated IPC version");
}
const rows = (text: string) => [...text.matchAll(/^\| `([a-z_0-9]+)` \|/gm)].map(m => m[1]!);
function compare(label: string, expected: string[], actual: string[]) {
  for (const name of expected) if (!actual.includes(name)) errors.push(`${label} missing row for ${name}`);
  for (const name of actual) if (!expected.includes(name)) errors.push(`${label} unexpected row for ${name}`);
}
compare("IPC", names, rows(protocol));
const actions = getStableActions({ chaosEnabled: true });
const catalog = integration.split("## 4. Actions")[1]?.split("## 5.")[0] ?? "";
compare("SDK", actions.map(a => a.name), rows(catalog));
const argumentCells = new Map(catalog.split("\n").filter(line => line.startsWith("| `")).map(line => {
  const [, name, args] = line.split("|");
  return [name!.trim().replaceAll("`", ""), args ?? ""];
}));
for (const action of actions) {
  const cell = argumentCells.get(action.name) ?? "";
  for (const key of Object.keys(action.schema?.properties ?? {})) {
    if (!cell.includes("`" + key + "`")) errors.push(action.name + " missing argument " + key);
  }
}

const files = ["README.md", "PLAN.md", "CONTRIBUTING.md", "SECURITY.md", ...fs.readdirSync(path.join(root, "docs"))
  .filter(file => file.endsWith(".md")).map(file => "docs/" + file)];
for (const file of files) {
  const markdown = read(file).replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  for (const match of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = match[1]!;
    if (/^[a-z]+:/i.test(href)) continue;
    const [target, anchor] = decodeURIComponent(href).split("#");
    const full = target ? path.resolve(root, path.dirname(file), target) : path.resolve(root, file);
    if (!fs.existsSync(full)) errors.push(`${file} missing target ${href}`);
    else if (anchor && full.endsWith(".md")) {
      const headings = [...read(full).matchAll(/^#+ (.+)$/gm)].map(m =>
        m[1]!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-"));
      if (!headings.includes(anchor)) errors.push(`${file} missing heading ${href}`);
    }
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Checked ${files.length} documents, ${names.length} IPC methods/events and ${actions.length} SDK actions.`);
}
