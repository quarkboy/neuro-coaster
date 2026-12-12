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
const ipcPort = 21633;
const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
const world = new WorldModel(client);
const userDataPath = path.join(config.rootDir, "run/test-path-motor");
fs.mkdirSync(userDataPath, { recursive: true });
try {
  const scenarioPath = path.join(config.rct2DataPath, "Scenarios", "Crazy Castle.SC6");
  launcher.start({ headless: false, scenarioPath, userDataPath, ipcPort, hostPort: 11633 });
  await client.connect();
  await client.registerAgent({ agentId: "path-test", agentName: "Path Test" });
  world.attach();
  const motor = new MotorEngine({ client, getSpeed: () => 8 });
  assert.ok((await motor.init()).available);
  const stage = new MotorStage(client, motor, { onNote: console.log });
  const engine = new LiveDirectorEngine({ client, world, stage, tracksDir: path.join(config.rct2DataPath, "Tracks") });
  await stage.dismissStartupWindows();
  await engine.setPaused(false);
  const before = await engine.listPaths();
  const detour = before.detours[0];
  assert.ok(detour && detour.gates.length > 1);
  client.executeBatch = async calls => assert.fail("Direct fallback: " + calls[0]?.action);
  const mark = await motor.actionMark();
  const result = await engine.managePaths("close", detour.id);
  console.log(result.message, (await motor.actionsSince(mark)).map(e => e.action));
  assert.ok(result.ok, result.message);
  const after = await engine.listPaths();
  assert.equal(after.active, before.active - detour.count);
  assert.equal(after.signed.length, detour.gates.length);
  for (const f of after.signed) {
    const r = await engine.managePaths("reopen", String(f.bannerId));
    assert.ok(r.ok, r.message);
  }
  assert.equal((await engine.listPaths()).active, before.active);
  console.log("Reopened all signs.");
  await stage.settle();
} finally {
  client.close();
  await launcher.stop();
}
