/** Exercise the patched graphical client and fail on any direct execution.
 * SDL's dummy display still runs the game windows, drawing loop and tools. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { LiveDirectorEngine } from "../packages/orchestrator/src/director/live-engine.ts";
import { MotorEngine } from "../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../packages/orchestrator/src/motor/motor-stage.ts";
import { WorldModel } from "../packages/orchestrator/src/world/world-model.ts";

if (!process.argv.includes("--visible")) {
  process.env.SDL_VIDEODRIVER = "dummy";
  process.env.SDL_RENDER_DRIVER = "software";
  process.env.SDL_AUDIODRIVER = "dummy";
}
const config = loadConfig();
const launcher = new OpenRct2Launcher(config);
const ipcPort = 21561;
const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
const world = new WorldModel(client);
const userDataPath = path.join(config.rootDir, "run/test-cleanup-motor");
fs.mkdirSync(userDataPath, { recursive: true });
try {
  const scenarioPath = path.resolve(process.argv[2]);
  launcher.start({ headless: false, scenarioPath, userDataPath, ipcPort, hostPort: 21461 });
  await client.connect();
  await client.registerAgent({ agentId: "cleanup-test", agentName: "Cleanup Test" });
  world.attach();
  const motor = new MotorEngine({ client, getSpeed: () => 8 });
  assert.ok((await motor.init()).available);
  const stage = new MotorStage(client, motor, { onNote: console.log });
  const engine = new LiveDirectorEngine({ client, world, stage, tracksDir: path.join(config.rct2DataPath, "Tracks") });
  await stage.dismissStartupWindows();
  await engine.setPaused(false);
  const view = await engine.refreshWorld();
  client.executeBatch = async calls => assert.fail("Direct fallback: " + calls[0]?.action);
  // Supply a recovery save with several reachable litter items.
  const mark = await motor.actionMark();
  const result = await engine.manageStaff({ action: "hire_cleanup", world: view });
  const entries = await motor.actionsSince(mark);
  console.log(result.message, entries.map(e => e.action));
  assert.ok(result.ok, result.message);
  assert.equal(entries.filter(e => e.action === "staffhire").length, 1);
  assert.ok(entries.filter(e => e.action === "peeppickup" && e.ok).length >= 4);
  assert.match(result.message, /[1-9] targeted items gone/);
  await stage.settle();
} finally {
  client.close();
  await launcher.stop();
}
