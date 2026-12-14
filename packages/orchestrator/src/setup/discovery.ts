import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { gameEntry, readableFile } from "../game-files.ts";

const game = "RollerCoaster Tycoon 2";
const triple = game + " Triple Thrill Pack";
const steamId = "285330";

function text(file: string): string {
  try {
    if (readableFile(file) && fs.statSync(file).size <= 2_000_000) return fs.readFileSync(file, "utf8");
  } catch { /* A stale or inaccessible configuration is only a hint. */ }
  return "";
}

function steamRegistry(): string | undefined {
  if (process.platform !== "win32" || !process.env.SystemRoot) return;
  try {
    const reg = path.join(process.env.SystemRoot, "System32", "reg.exe");
    const result = execFileSync(reg, ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"],
      { windowsHide: true, timeout: 1500, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /REG_SZ\s+([^\r\n]+)/i.exec(result)?.[1].trim();
  } catch { return; }
}

export function installationHints(home = os.homedir(), env = process.env, platform = process.platform) {
  const windows = platform === "win32";
  const local = env.XDG_DATA_HOME || path.join(home, ".local/share");
  const config = env.XDG_CONFIG_HOME || path.join(home, ".config");
  const program = [env.ProgramFiles, env["ProgramFiles(x86)"]].filter((s): s is string => !!s);
  const steam = windows
    ? [steamRegistry(), ...program.map(p => path.join(p, "Steam"))]
    : [path.join(local, "Steam"), path.join(home, ".steam/steam"), path.join(home, ".steam/root"),
       path.join(home, ".var/app/com.valvesoftware.Steam/.local/share/Steam"),
       path.join(home, "snap/steam/common/.local/share/Steam")];
  const open = windows
    ? [path.join(home, "Documents/OpenRCT2"), path.join(env.APPDATA || home, "OpenRCT2"),
       path.join(env.LOCALAPPDATA || home, "OpenRCT2")]
    : [path.join(config, "OpenRCT2"), path.join(home, ".config/openrct2"),
       path.join(home, ".var/app/io.openrct2.OpenRCT2/config/OpenRCT2")];
  const drives = windows ? [path.parse(home).root] : [path.join(env.WINEPREFIX || path.join(home, ".wine"), "drive_c")];
  const hints = new Map<string, string>();
  function add(source: string, folder?: string) {
    if (!folder || !path.isAbsolute(folder) || !fs.existsSync(folder)) return;
    const root = path.resolve(folder);
    if (!hints.has(root)) hints.set(root, source);
  }
  for (const dir of open) {
    const setting = /^\s*game_path\s*=\s*"?([^"\r\n]+)"?/im.exec(text(path.join(dir, "config.ini")));
    if (setting) add("OpenRCT2", setting[1].trim().replaceAll("\\\\", "\\"));
  }
  const libraries = new Set<string>();
  for (const root of steam) {
    if (!root) continue;
    libraries.add(root);
    const vdf = text(path.join(root, "steamapps/libraryfolders.vdf"));
    for (const match of vdf.matchAll(/"(?:path|\d+)"\s*"([^"]+)"/gi)) {
      const dir = match[1].replaceAll("\\\\", "\\");
      if (path.isAbsolute(dir)) libraries.add(dir);
    }
  }
  for (const library of libraries) {
    const apps = path.join(library, "steamapps");
    const manifest = text(path.join(apps, "appmanifest_" + steamId + ".acf"));
    const install = /"installdir"\s*"([^"/\\]+)"/i.exec(manifest)?.[1];
    const common = path.join(apps, "common");
    if (install) add("Steam", path.join(common, install));
    add("Steam", gameEntry(common, game));
    add("Steam", gameEntry(common, triple));
    if (!windows) drives.push(path.join(apps, "compatdata", steamId, "pfx/drive_c"));
  }
  for (const drive of drives) {
    add("GOG", path.join(drive, "GOG Games", triple));
    for (const dir of windows ? program : ["Program Files", "Program Files (x86)"].map(p => path.join(drive, p))) {
      for (const vendor of ["GOG Galaxy/Games", "GalaxyClient/Games"]) add("GOG", path.join(dir, vendor, triple));
      for (const vendor of ["Infogrames", "Infogrames Interactive", "Atari", "Steam/steamapps/common", ""]) {
        add(windows ? "Windows" : "Wine / Proton", gameEntry(path.join(dir, vendor), game));
      }
    }
  }
  for (const name of [game, triple]) {
    for (const parent of ["Games", "GOG Games", "Games/Heroic"]) add("Games", path.join(home, parent, name));
  }
  for (const folder of [path.join(home, "rct2"), path.join(local, "openrct2/rct2"), "/usr/share/games/rct2", "/opt/rct2"]) {
    add("Local", folder);
  }
  return hints;
}

function validSprites(file: string): boolean {
  if (!readableFile(file)) return false;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const header = Buffer.alloc(8);
      if (fs.readSync(fd, header) !== 8) return false;
      // OpenRCT2 v0.5.7 SPR_G1_END and the 16-byte StoredG1Element directory.
      const count = header.readUInt32LE(0), pixels = header.readUInt32LE(4);
      return count >= 29294 && pixels > 0 && fs.fstatSync(fd).size >= 8 + count * 16 + pixels;
    } finally { fs.closeSync(fd); }
  } catch { return false; }
}

function names(folder: string): string[] {
  try { return fs.readdirSync(folder).map(file => file.toLowerCase()); }
  catch { return []; }
}

export function inspectInstallation(root: string) {
  const errors: string[] = [];
  const spriteFile = gameEntry(gameEntry(root, "Data"), "g1.dat");
  if (!validSprites(spriteFile)) errors.push("Data/g1.dat is missing, unreadable or damaged.");
  const objects = gameEntry(root, "ObjData");
  const files = names(objects);
  if (!files.some(file => file.endsWith(".dat") && readableFile(gameEntry(objects, file)))) {
    errors.push("ObjData needs the original RCT2 object files.");
  }
  const packs = [];
  if (readableFile(gameEntry(objects, "londonbs.dat"))) packs.push("Wacky Worlds");
  if (readableFile(gameEntry(objects, "1920racr.dat"))) packs.push("Time Twister");
  const designs = names(gameEntry(root, "Tracks")).filter(file => /\.td[46]$/.test(file)).length;
  return { root, errors, packs, designs };
}
