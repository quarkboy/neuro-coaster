/**
 * Writes docs/window-audit.md from the control registry
 * (packages/orchestrator/src/motor/controls.ts). With `--check` it only
 * reports whether the file is up to date.
 */
import fs from "node:fs";
import path from "node:path";
import { renderWindowAudit } from "../packages/orchestrator/src/motor/controls.ts";

const file = path.join(import.meta.dirname, "..", "docs", "window-audit.md");
const wanted = renderWindowAudit() + "\n";
const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";

if (process.argv.includes("--check")) {
  if (current !== wanted) {
    console.error("docs/window-audit.md is out of date; run `npm run audit:windows`.");
    process.exit(1);
  }
  console.log("docs/window-audit.md is up to date.");
} else if (current === wanted) {
  console.log("docs/window-audit.md already up to date.");
} else {
  fs.writeFileSync(file, wanted, "utf8");
  console.log("Wrote docs/window-audit.md.");
}
