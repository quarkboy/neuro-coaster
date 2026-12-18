import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig, type AppConfig } from "../../packages/orchestrator/src/config.ts";
import { createSession } from "../../packages/orchestrator/src/session/session.ts";
import type { SessionSettings } from "../../packages/orchestrator/src/settings.ts";
import { MockNeuroServer } from "./mock-neuro-server.ts";

export interface HeadlessGameOptions {
  /** The game's user folder, relative to the repository root. Removed afterwards. */
  userDir: string;
  /** Ports no other live test uses, so test files can run side by side. */
  ipcPort: number;
  hostPort: number;
  /** The default scenario when left out. */
  scenarioPath?: string;
  requestTimeoutMs?: number;
}

/**
 * Runs `body` against a headless game with nothing but an IPC client
 * connected. Stops the game and removes its user folder afterwards, also
 * when `body` throws.
 */
export async function withHeadlessGame(
  options: HeadlessGameOptions,
  body: (client: IpcClient, config: AppConfig) => Promise<void>,
): Promise<void> {
  const config = loadConfig();
  const userDataPath = path.resolve(config.rootDir, options.userDir);
  const launcher = new OpenRct2Launcher(config);
  const client = new IpcClient({
    host: "127.0.0.1",
    port: options.ipcPort,
    requestTimeoutMs: options.requestTimeoutMs ?? 15_000,
  });
  try {
    launcher.start({
      headless: true,
      userDataPath,
      ipcPort: options.ipcPort,
      hostPort: options.hostPort,
      ...(options.scenarioPath ? { scenarioPath: options.scenarioPath } : {}),
    });
    // Allow for a cold engine start on a busy machine.
    await client.connect(160);
    await body(client, config);
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
}

export interface LiveDirectorOptions {
  /** The game's user folder, relative to the repository root. Each live test has its own. */
  userDir: string;
  /** Ports no other live test uses, so test files can run side by side. */
  ipcPort: number;
  hostPort: number;
  ipcRequestTimeoutMs?: number;
  settings?: Partial<SessionSettings>;
  scenarioPath?: string;
}

export interface LiveDirector {
  session: ReturnType<typeof createSession>;
  srv: MockNeuroServer;
}

/**
 * Runs `body` against a headless game with the director connected to a mock
 * Neuro server, once the director has registered its actions. Closes both
 * afterwards, also when `body` throws.
 */
export async function withLiveDirector(
  options: LiveDirectorOptions,
  body: (live: LiveDirector) => Promise<void>,
): Promise<void> {
  const config = loadConfig(options.scenarioPath ? { defaultScenario: options.scenarioPath } : {});
  const srv = await MockNeuroServer.start();
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: `ws://127.0.0.1:${srv.port}`,
    ipcRequestTimeoutMs: options.ipcRequestTimeoutMs ?? 20_000,
    launch: {
      userDataPath: path.resolve(config.rootDir, options.userDir),
      ipcPort: options.ipcPort,
      hostPort: options.hostPort,
    },
    ...(options.settings ? { settings: options.settings } : {}),
  });
  try {
    await session.connect();
    await session.startDirector();
    await srv.waitForFrame((f) => f.command === "actions/register");
    await body({ session, srv });
  } finally {
    await session.close();
    await srv.close();
  }
}
