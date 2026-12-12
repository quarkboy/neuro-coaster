/** Exercise the patched graphical client and verify native patrol strokes.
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
const ipcPort = 19776;
const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
const world = new WorldModel(client);
const userDataPath = path.join(config.rootDir, "run/test-patrol-motor");
fs.mkdirSync(userDataPath, { recursive: true });
try {
  const scenarioPath = path.join(config.rct2DataPath, "Scenarios", "Crazy Castle.SC6");
  launcher.start({ headless: false, scenarioPath, userDataPath, ipcPort, hostPort: 11776 });
  await client.connect();
  await client.registerAgent({ agentId: "patrol-test", agentName: "Patrol Test" });
  world.attach();
  const motor = new MotorEngine({ client, getSpeed: () => 8 });
  assert.ok((await motor.init()).available);
  const stage = new MotorStage(client, motor, { onNote: console.log });
  const engine = new LiveDirectorEngine({ client, world, stage, tracksDir: path.join(config.rct2DataPath, "Tracks") });
  await stage.dismissStartupWindows();
  await engine.setPaused(false);
  await engine.refreshWorld();
  const hire = await client.executeBatch([0, 1].map(staffType => ({
    action: "staffhire", args: { autoPosition: true, staffType, costumeIndex: 0, staffOrders: staffType ? 3 : 7 },
  })), true);
  assert.ok(hire.results.every(r => r.ok));
  client.executeBatch = async () => assert.fail("Direct patrol fallback");
  for (const role of ["handyman", "mechanic"]) {
    const id = (await client.getStaff()).find(s => s.staffType === role)!.id;
    for (const [mode, size, left] of [[0, 6, 36], [1, 4, 20], [1, 6, 0]]) {
      const mark = await motor.actionMark();
      const args = { id, mode, x1: 40 * 32, x2: (39 + size) * 32, y1: 40 * 32, y2: (39 + size) * 32 };
      const result = await stage.performActions([{ action: "staffsetpatrolarea", args }], true);
      assert.ok(result.results[0]?.ok);
      const actions = (await motor.actionsSince(mark)).filter(e => e.action === "staffsetpatrolarea");
      assert.ok(actions.length && actions.every(e => e.ok && e.args.mode === mode));
      if (left) {
        assert.equal(actions.length, 1);
        for (const [key, value] of Object.entries(args)) assert.equal(actions[0].args[key], value);
      }
      const actual = (await client.getStaff()).find(s => s.id === id)?.patrol;
      assert.equal(actual?.length, left);
      console.log(role, mode ? "erase" : "paint", actions.length, "native actions,", left, "tiles left");
    }
  }
  await stage.settle();
} finally {
  client.close();
  await launcher.stop();
}
