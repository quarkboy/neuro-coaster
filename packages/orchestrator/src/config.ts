import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AppConfig {
  rootDir: string;
  rct2DataPath: string;
  openrct2GuiBin: string;
  openrct2CliBin: string;
  openrct2DataPath: string;
  userDataPath: string;
  pluginBundlePath: string;
  ipcHost: string;
  ipcPort: number;
  hostPort: number;
  neuroSdkWsUrl: string;
  consolePort: number;
  defaultScenario: string;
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
  return path.resolve(here, "../../..");
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const rootDir = overrides.rootDir ?? getRepoRoot();
  const dotEnv = parseDotEnv(path.join(rootDir, ".env"));
  const read = (k: string): string | undefined => process.env[k] ?? dotEnv[k];

  const rct2DataPath = resolveFromRoot(
    rootDir,
    overrides.rct2DataPath ?? read("RCT2_DATA_PATH") ?? "./vendor/rct2",
  );
  const openrct2GuiBin = resolveFromRoot(
    rootDir,
    overrides.openrct2GuiBin ??
      read("OPENRCT2_BIN") ??
      "./vendor/openrct2-app/usr/bin/openrct2",
  );
  const openrct2CliBin = resolveFromRoot(
    rootDir,
    overrides.openrct2CliBin ??
      read("OPENRCT2_CLI_BIN") ??
      "./vendor/openrct2-app/usr/bin/openrct2-cli",
  );
  const openrct2DataPath = resolveFromRoot(
    rootDir,
    overrides.openrct2DataPath ??
      read("OPENRCT2_DATA_PATH") ??
      "./vendor/openrct2-app/usr/share/openrct2",
  );
  const userDataPath = resolveFromRoot(
    rootDir,
    overrides.userDataPath ??
      read("OPENRCT2_USER_DATA_PATH") ??
      "./run/openrct2-user",
  );
  const pluginBundlePath = resolveFromRoot(
    rootDir,
    overrides.pluginBundlePath ?? "./dist/plugin/neuro-coaster.js",
  );
  const defaultScenario = resolveFromRoot(
    rootDir,
    overrides.defaultScenario ??
      read("DEFAULT_SCENARIO") ??
      path.join(rct2DataPath, "Scenarios", "Crazy Castle.SC6"),
  );

  return {
    rootDir,
    rct2DataPath,
    openrct2GuiBin,
    openrct2CliBin,
    openrct2DataPath,
    userDataPath,
    pluginBundlePath,
    ipcHost: overrides.ipcHost ?? read("IPC_HOST") ?? "127.0.0.1",
    ipcPort: overrides.ipcPort ?? parseIntOrDefault(read("IPC_PORT"), 11753),
    hostPort: overrides.hostPort ?? parseIntOrDefault(read("HOST_PORT"), 11799),
    neuroSdkWsUrl:
      overrides.neuroSdkWsUrl ?? read("NEURO_SDK_WS_URL") ?? "ws://127.0.0.1:8000",
    consolePort:
      overrides.consolePort ?? parseIntOrDefault(read("CONSOLE_PORT"), 4185),
    defaultScenario,
  };
}
