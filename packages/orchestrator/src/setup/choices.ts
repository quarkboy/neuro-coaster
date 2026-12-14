import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppConfig } from "../config.ts";
import { readableFile } from "../game-files.ts";
import { loadLaunch, players, sdkAddress, type LaunchSettings } from "../launch-settings.ts";
import { listScenarios } from "../session/stream-manager.ts";
import { inspectInstallation, installationHints } from "./discovery.ts";

const allowed = /\.(?:sc6|park|sv6)$/i;

function localPath(base: string, input: unknown): string {
  if (typeof input !== "string" || !input.trim() || /[\x00-\x1f"]/.test(input)) throw new Error("Choose a local path.");
  return path.resolve(base, input.trim());
}

export function browse(input: unknown, parks: boolean) {
  const home = os.homedir();
  const folder = localPath(home, input || home);
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  const folders: string[] = [], files: string[] = [];
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    try {
      if (entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(full).isDirectory())) folders.push(full);
      else if (parks && entry.isFile() && allowed.test(full)) files.push(full);
    } catch { /* Skip inaccessible symlinks. */ }
  }
  const roots = process.platform === "win32"
    ? Array.from("CDEFGHIJKLMNOPQRSTUVWXYZAB", drive => drive + ":\\").filter(p => fs.existsSync(p))
    : ["/"];
  return { folder, home, roots, parent: path.dirname(folder), folders: folders.sort(), files: files.sort() };
}

export function checkFolder(config: AppConfig, input: unknown) {
  const root = localPath(config.rootDir, input);
  const result = inspectInstallation(root);
  const parks = listScenarios({ rct2DataPath: root, defaultScenario: "" })
    .filter(p => readableFile(p.path));
  const saveDir = path.join(config.userDataPath, "save");
  if (fs.existsSync(saveDir)) {
    try {
      for (const file of fs.readdirSync(saveDir)) {
        const full = path.join(saveDir, file);
        if (allowed.test(file) && readableFile(full)) parks.push({ path: full, name: "Save / " + file });
      }
    } catch { /* Saves are optional. */ }
  }
  return { ...result, parks };
}

export function defaults(config: AppConfig) {
  const saved = loadLaunch(config.rootDir, config.userDataPath);
  const candidates = new Map([[config.rct2DataPath, "Configured folder"]]);
  if (saved) candidates.set(saved.assets, "Last used");
  for (const [folder, name] of installationHints()) if (!candidates.has(folder)) candidates.set(folder, name);
  const seen = new Set<string>();
  const installs = [];
  for (const [folder, name] of candidates) {
    try {
      const real = fs.realpathSync(folder);
      if (seen.has(real) || inspectInstallation(folder).errors.length) continue;
      seen.add(real);
      installs.push({ folder, name });
    } catch { /* Ignore stale paths. */ }
  }
  const preferred = installs.find(i => i.folder === saved?.assets) ?? installs[0];
  const park = [saved?.park, config.defaultScenario].find(file => file && allowed.test(file) && readableFile(file));
  let sdk = "";
  try { sdk = sdkAddress("custom", config.neuroSdkWsUrl); } catch { /* Never echo embedded credentials. */ }
  return { installs, assets: preferred?.folder ?? saved?.assets ?? config.rct2DataPath,
    player: saved?.player ?? "demo", sdk: saved?.sdk || sdk, park };
}

export function validateChoice(config: AppConfig, body: Record<string, unknown>): LaunchSettings {
  const assets = localPath(config.rootDir, body.assets);
  const { errors } = inspectInstallation(assets);
  if (errors.length) throw new Error(errors.join(" "));
  const park = localPath(config.rootDir, body.park);
  if (!allowed.test(park) || !readableFile(park)) throw new Error("Select a readable .SC6, .park or .SV6 file.");
  const player = players.find(p => p === body.player);
  if (!player) throw new Error("Select a player.");
  return { assets, park, player, sdk: sdkAddress(player, String(body.sdk ?? "")) };
}
