import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const players = ["demo", "gary", "neuro", "custom"] as const;
export interface LaunchSettings {
  assets: string;
  park: string;
  player: typeof players[number];
  sdk: string;
}

export function sdkAddress(player: LaunchSettings["player"], raw: string): string {
  if (player === "demo") return "";
  let url: URL;
  try { url = new URL(raw); }
  catch { throw new Error("Enter a WebSocket address beginning with ws:// or wss://."); }
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use a ws:// or wss:// endpoint without credentials, query parameters or fragments.");
  }
  if (player === "gary" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Gary uses a local server. Choose Custom for a remote endpoint.");
  }
  return url.href;
}

function relative(root: string, file: string) {
  const rel = path.relative(root, file);
  return rel.startsWith("..") || path.isAbsolute(rel) ? file : rel || ".";
}

export function saveLaunch(root: string, profile: string, settings: LaunchSettings) {
  fs.mkdirSync(profile, { recursive: true });
  const file = path.join(profile, "launcher.json");
  const tmp = file + "." + randomUUID();
  const data = { player: settings.player, sdk: sdkAddress(settings.player, settings.sdk),
    assets: relative(root, settings.assets), park: relative(root, settings.park) };
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function loadLaunch(root: string, profile: string): LaunchSettings | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(profile, "launcher.json"), "utf8"));
    if (!players.includes(data.player) || typeof data.sdk !== "string") return;
    return { player: data.player, sdk: sdkAddress(data.player, data.sdk),
      assets: path.resolve(root, data.assets), park: path.resolve(root, data.park) };
  } catch { return; }
}
