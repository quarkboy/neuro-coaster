import { loadLaunch } from "./launch-settings.ts";
import { gameEntry } from "./game-files.ts";
import { portable, runtimeLayout } from "./runtime-layout.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AppConfig {
  rootDir: string;
  rct2DataPath: string;
  /** The GUI binary sessions launch: `OPENRCT2_BIN` if set, else the patched build if it exists, else the stock one. */
  openrct2GuiBin: string;
  /** Which of those three it is. */
  openrct2GuiBinSource: "configured" | "patched" | "stock";
  /** Where `scripts/build-openrct2.sh` puts the patched GUI binary, whether or not it is there. */
  openrct2PatchedGuiBin: string;
  /** The headless CLI binary sessions launch: `OPENRCT2_CLI_BIN` if set, else the patched build if it exists, else the stock one. */
  openrct2CliBin: string;
  /** Which of those three it is. */
  openrct2CliBinSource: "configured" | "patched" | "stock";
  /** Where `scripts/build-openrct2.sh` puts the patched CLI binary, whether or not it is there. */
  openrct2PatchedCliBin: string;
  openrct2DataPath: string;
  userDataPath: string;
  pluginBundlePath: string;
  ipcHost: string;
  ipcPort: number;
  hostPort: number;
  neuroSdkWsUrl: string;
  consoleHost: string;
  consolePort: number;
  consoleToken?: string;
  defaultScenario: string;
  /** Starting pace of the on-screen cursor (`MOTOR_SPEED`): 1 is human speed, 0 skips the motion. */
  motorSpeed: number;
}

export const MOTOR_SPEED_MAX = 4;

/** Reads a motor speed as typed by a person (`.env`, a CLI flag). Throws on anything but a number from 0 to the maximum. */
export function parseMotorSpeedText(raw: string, source: string): number {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value) || value < 0 || value > MOTOR_SPEED_MAX) {
    throw new Error(`${source} expects a number from 0 to ${MOTOR_SPEED_MAX} (0 = instant, 1 = human speed), got "${raw}"`);
  }
  return value;
}

function parseDotEnv(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) {
    return {};
  }
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function resolveFromRoot(rootDir: string, p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(rootDir, p);
}

function parseIntOrDefault(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, portable ? ".." : "../../..");
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const rootDir = overrides.rootDir ?? getRepoRoot();
  const layout = runtimeLayout(rootDir, portable, process.platform);
  const dotEnv = parseDotEnv(path.join(rootDir, ".env"));
  const read = (k: string): string | undefined => process.env[k] ?? dotEnv[k];

  const userDataPath = resolveFromRoot(
    rootDir,
    overrides.userDataPath ??
      read("OPENRCT2_USER_DATA_PATH") ??
      layout.profile,
  );
  const saved = portable ? loadLaunch(rootDir, userDataPath) : undefined;
  const rct2DataPath = resolveFromRoot(
    rootDir,
    overrides.rct2DataPath ?? read("RCT2_DATA_PATH") ?? saved?.assets ?? layout.assets,
  );
  // The patched build (scripts/build-openrct2.sh) is what gives the session a cursor, so it is
  // used whenever it has been built. Naming a binary explicitly still wins.
  const openrct2PatchedGuiBin = layout.gui;
  const configuredGuiBin = overrides.openrct2GuiBin ?? read("OPENRCT2_BIN");
  const openrct2GuiBinSource = configuredGuiBin
    ? "configured"
    : portable || fs.existsSync(openrct2PatchedGuiBin)
      ? "patched"
      : "stock";
  const openrct2GuiBin =
    openrct2GuiBinSource === "patched"
      ? openrct2PatchedGuiBin
      : resolveFromRoot(rootDir, configuredGuiBin ?? "./vendor/openrct2-app/usr/bin/openrct2");
  const openrct2PatchedCliBin = layout.cli;
  const configuredCliBin = overrides.openrct2CliBin ?? read("OPENRCT2_CLI_BIN");
  const openrct2CliBinSource = configuredCliBin
    ? "configured"
    : portable || fs.existsSync(openrct2PatchedCliBin)
      ? "patched"
      : "stock";
  const openrct2CliBin =
    openrct2CliBinSource === "patched"
      ? openrct2PatchedCliBin
      : resolveFromRoot(rootDir, configuredCliBin ?? "./vendor/openrct2-app/usr/bin/openrct2-cli");
  const openrct2DataPath = resolveFromRoot(
    rootDir,
    overrides.openrct2DataPath ??
      read("OPENRCT2_DATA_PATH") ??
      layout.data,
  );
  const pluginBundlePath = resolveFromRoot(
    rootDir,
    overrides.pluginBundlePath ?? layout.plugin,
  );
  const defaultScenario = resolveFromRoot(
    rootDir,
    overrides.defaultScenario ??
      read("DEFAULT_SCENARIO") ??
      (saved?.assets === rct2DataPath ? saved.park : undefined) ??
      gameEntry(gameEntry(rct2DataPath, "Scenarios"), "Crazy Castle.SC6"),
  );

  return {
    rootDir,
    rct2DataPath,
    openrct2GuiBin,
    openrct2GuiBinSource,
    openrct2PatchedGuiBin,
    openrct2CliBin,
    openrct2CliBinSource,
    openrct2PatchedCliBin,
    openrct2DataPath,
    userDataPath,
    pluginBundlePath,
    ipcHost: overrides.ipcHost ?? read("IPC_HOST") ?? "127.0.0.1",
    ipcPort: overrides.ipcPort ?? parseIntOrDefault(read("IPC_PORT"), 11753),
    hostPort: overrides.hostPort ?? parseIntOrDefault(read("HOST_PORT"), 11799),
    neuroSdkWsUrl:
      overrides.neuroSdkWsUrl ?? read("NEURO_SDK_WS_URL") ?? (saved?.sdk || "ws://127.0.0.1:8000"),
    consoleHost: overrides.consoleHost ?? read("CONSOLE_HOST") ?? "127.0.0.1",
    consolePort:
      overrides.consolePort ?? parseIntOrDefault(read("CONSOLE_PORT"), 4185),
    ...(() => {
      const token = (overrides.consoleToken ?? read("CONSOLE_TOKEN"))?.trim();
      return token ? { consoleToken: token } : {};
    })(),
    defaultScenario,
    motorSpeed: overrides.motorSpeed ?? (read("MOTOR_SPEED") ? parseMotorSpeedText(read("MOTOR_SPEED")!, "MOTOR_SPEED") : 1),
  };
}
