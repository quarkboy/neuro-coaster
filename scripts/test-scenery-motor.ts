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
const ipcPort = 19774;
const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
const world = new WorldModel(client);
const userDataPath = path.join(config.rootDir, "run/test-scenery-motor");
fs.mkdirSync(userDataPath, { recursive: true });
try {
  const scenarioPath = path.join(config.rct2DataPath, "Scenarios", "Crazy Castle.SC6");
  launcher.start({ headless: false, scenarioPath, userDataPath, ipcPort, hostPort: 11774 });
  await client.connect();
  await client.registerAgent({ agentId: "scenery-test", agentName: "Scenery Test" });
  world.attach();
  const motor = new MotorEngine({ client, getSpeed: () => 8 });
  assert.ok((await motor.init()).available);
  const stage = new MotorStage(client, motor, { onNote: console.log });
  const engine = new LiveDirectorEngine({ client, world, stage, tracksDir: path.join(config.rct2DataPath, "Tracks") });
  await stage.dismissStartupWindows();
  await engine.setPaused(false);
  const view = await engine.refreshWorld();
  client.executeBatch = async calls => assert.fail("Direct fallback: " + calls[0]?.action);
  type Job = Parameters<typeof engine.decorateArea>[0];
  const run = async (style: string, options: Partial<Job>, expected: string[]) => {
    const mark = await motor.actionMark();
    const outcome = await engine.decorateArea({ targetType: "entrance", style, density: "light", world: view, ...options });
    const entries = await motor.actionsSince(mark);
    console.log(outcome.message);
    assert.ok(outcome.ok, outcome.message);
    assert.deepEqual(entries.map(e => e.action), expected);
    assert.ok(entries.every(e => e.ok));
  };
  await run("gardens", { colorTheme: "wood", budgetCapTenths: 170 }, ["smallsceneryplace"]);
  await run("gardens", { mode: "recolor", colorTheme: "neon" }, ["smallscenerysetcolour"]);
  await run("structures", { mode: "restyle" }, ["smallsceneryplace"]);
  await run("auto", { mode: "remove" }, ["smallsceneryremove"]);
  await run("trees", { placement: "stacked", budgetCapTenths: 350 }, ["smallsceneryplace","smallsceneryplace"]);
  const grid = await world.getGrid();
  let stack = false;
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const d = grid.get(x,y)?.decorations;
    if (d?.length === 2 && d[1]!.z > d[0]!.z) stack = true;
  }
  assert.ok(stack, "Expected one raised decoration above its support");
  await run("auto", { mode: "remove" }, ["smallsceneryremove","smallsceneryremove"]);
  for (const [style, prefix, name] of [["signs","largescenery","signsetname"],
    ["signs","wall","signsetname"], ["banners","banner","bannersetname"]] as const) {
    await run(style, { layout: prefix === "wall" ? "border" : "auto", colorTheme: "wood", signText: "Hi" },
      [prefix + "place", name]);
    await run(style, { mode: "restyle", signText: "Welcome" }, [name]);
    await run(style, { mode: "recolor", colorTheme: "neon" }, [prefix + "setcolour"]);
    await run(style, { mode: "remove" }, [prefix + "remove"]);
  }
  await run("auto", { layout: "plaza", colorTheme: "pastel", signText: "Meet here", budgetCapTenths: 2500 }, [
    "largesceneryplace", "largesceneryplace", "wallplace", "wallplace", "wallplace",
    "smallsceneryplace", "smallsceneryplace", "smallsceneryplace", "smallsceneryplace", "signsetname",
  ]);
  await stage.settle();
} finally {
  client.close();
  await launcher.stop();
}
