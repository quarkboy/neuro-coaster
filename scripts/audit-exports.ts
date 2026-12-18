/**
 * Fails when a package exports a function, class, constant or enum that no
 * other file uses.
 *
 * An export nothing imports is either dead code or a private helper that
 * should lose its `export`. Use by a test or a script counts as use. Types
 * and interfaces are left alone: they name the shapes of exported values and
 * of the wire protocol, whoever spells them out. The
 * comparison is by identifier, so an unrelated name spelled the same way in
 * another file hides a finding: this catches leftovers, it proves nothing.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const files = new Set(["tsconfig.json", "tsconfig.plugin.json"].flatMap(name => {
  const config = ts.readConfigFile(path.join(root, name), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  return ts.parseJsonConfigFileContent(config.config, ts.sys, root).fileNames.filter(f => !f.endsWith(".d.ts"));
}));

const identifiers = new Map<string, Set<string>>();
const exported: { file: string; name: string; line: number }[] = [];
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const seen = new Set<string>();
  identifiers.set(file, seen);
  (function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) seen.add(node.text);
    ts.forEachChild(node, visit);
  })(source);

  const relative = path.relative(root, file).split(path.sep).join("/");
  if (!relative.startsWith("packages/")) continue;
  for (const statement of source.statements) {
    if (!ts.canHaveModifiers(statement)) continue;
    if (!ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
    const names = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.map(d => d.name)
      : [(statement as ts.DeclarationStatement).name];
    for (const name of names) {
      if (!name || !ts.isIdentifier(name)) continue;
      const line = source.getLineAndCharacterOfPosition(name.getStart(source)).line + 1;
      exported.push({ file, name: name.text, line });
    }
  }
}

const unused = exported.filter(({ file, name }) =>
  ![...identifiers].some(([other, seen]) => other !== file && seen.has(name)));
for (const { file, name, line } of unused) {
  console.log(`${path.relative(root, file).split(path.sep).join("/")}:${line} ${name}`);
}
if (unused.length) {
  console.error(`\n${unused.length} exported value${unused.length === 1 ? " is" : "s are"} used by no other file. ` +
    "Remove the export, or the code if nothing in its own file uses it either.");
  process.exitCode = 1;
} else {
  console.log(`Checked ${exported.length} exported values in ${files.size} files: each is used by another file.`);
}
