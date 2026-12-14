import fs from "node:fs";
import path from "node:path";

/** Original discs and storefronts use different capitalisation on Linux. */
export function gameEntry(dir: string, name: string): string {
  const expected = path.join(dir, name);
  if (fs.existsSync(expected)) return expected;
  try {
    const actual = fs.readdirSync(dir).find(entry => entry.toLowerCase() === name.toLowerCase());
    if (actual) return path.join(dir, actual);
  } catch { /* An incomplete installation gets diagnostics in the launcher. */ }
  return expected;
}

export function readableFile(file: string): boolean {
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || !info.size) return false;
    fs.accessSync(file, fs.constants.R_OK);
    return true;
  } catch { return false; }
}
