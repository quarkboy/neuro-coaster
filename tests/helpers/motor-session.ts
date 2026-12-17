import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../../packages/orchestrator/src/config.ts";
import { LiveDirectorEngine } from "../../packages/orchestrator/src/director/live-engine.ts";
import { MotorEngine } from "../../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../../packages/orchestrator/src/motor/motor-stage.ts";
import { WorldModel } from "../../packages/orchestrator/src/world/world-model.ts";

interface MotorTestOptions {
  agentId: string;
  agentName: string;
  ipcPort: number;
  hostPort: number;
  userDir: string;
  scenario?: string;
  save?: string;
}

export interface MotorTestSession {
  client: IpcClient;
  world: WorldModel;
  motor: MotorEngine;
  stage: MotorStage;
  engine: LiveDirectorEngine;
  /** Where the game and the director keep saved track designs. */
  savedTracksDir: string;
}

/** Launch the real graphical game. SDL's dummy display still runs the windows,
 * drawing loop and tools. Pass --visible on a desktop to watch the same test. */
export async function withMotorSession(
  options: MotorTestOptions,
  test: (session: MotorTestSession) => Promise<void>,
): Promise<void> {
  if (!process.argv.includes("--visible")) {
    process.env.SDL_VIDEODRIVER = "dummy";
    process.env.SDL_RENDER_DRIVER = "software";
    process.env.SDL_AUDIODRIVER = "dummy";
  }
  const config = loadConfig();
  const launcher = new OpenRct2Launcher(config);
  const { ipcPort, hostPort, agentId, agentName } = options;
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  const world = new WorldModel(client);
  const userDataPath = path.join(config.rootDir, options.userDir);
  fs.mkdirSync(userDataPath, { recursive: true });
  const scenarioPath = options.save
    ? path.resolve(options.save)
    : path.join(config.rct2DataPath, "Scenarios", options.scenario ?? "Crazy Castle.SC6");
  try {
    launcher.start({ headless: false, scenarioPath, userDataPath, ipcPort, hostPort });
    await client.connect(150);
    await client.registerAgent({ agentId, agentName });
    world.attach();
    const motor = new MotorEngine({ client, getSpeed: () => 8 });
    assert.ok((await motor.init()).available);
    const stage = new MotorStage(client, motor, { onNote: console.log });
    const engine = new LiveDirectorEngine({
      client,
      world,
      stage,
      tracksDir: path.join(config.rct2DataPath, "Tracks"),
      savedTracksDir: path.join(userDataPath, "track"),
    });
    await stage.dismissStartupWindows();
    await engine.setPaused(false);
    try {
      await test({ client, world, motor, stage, engine, savedTracksDir: path.join(userDataPath, "track") });
    } finally {
      await stage.settle();
    }
  } finally {
    client.close();
    await launcher.stop();
  }
}

/** Start after fixture setup so the log only includes fallbacks under test. */
export function recordDirectActions(client: IpcClient): string[] {
  const actions: string[] = [];
  const execute = client.executeBatch.bind(client);
  client.executeBatch = (calls, stop) => {
    actions.push(...calls.map((call) => call.action));
    return execute(calls, stop);
  };
  return actions;
}
