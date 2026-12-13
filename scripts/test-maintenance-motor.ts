/** Pass a park with large, unbalanced automatic patrols. */
import assert from "node:assert/strict";
import path from "node:path";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import { MockNeuroServer } from "../tests/helpers/mock-neuro-server.ts";

process.env.SDL_VIDEODRIVER = "dummy";
process.env.SDL_RENDER_DRIVER = "software";
process.env.SDL_AUDIODRIVER = "dummy";
assert.ok(process.argv[2], "Supply a park save with large, unbalanced automatic patrols.");
const srv = await MockNeuroServer.start();
const session = createSession({
  config: loadConfig({ defaultScenario: path.resolve(process.argv[2]) }),
  headless: false, neuroWsUrl: "ws://127.0.0.1:" + srv.port,
  launch: { userDataPath: path.resolve("run/test-work"), ipcPort: 21631, hostPort: 11631 },
  settings: { slowMaintenance: true, autoCamera: false, motorSpeed: 4 },
});
try {
  await session.connect();
  await session.startDirector();
  await srv.waitForFrame(f => f.command === "actions/register");
  await session.engine.setPaused(false);
  await session.engine.setGameSpeed(4);
  const mark = await session.motor.actionMark();
  const start = srv.frames.length;
  const context = async (text: string) => {
    const frame = await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes(text), start, 30000);
    console.log(String(frame.data?.message).slice(0, 200));
  };
  srv.sendAction("start", "manage_staff", { action: "rebalance_cleaners" });
  await context("stroke");
  assert.equal((await session.ipc.getSnapshot()).gameSpeed, 1);
  srv.sendAction("inspect", "inspect_park", { topic: "staff" });
  await context("Handyman patrols cover");
  assert.ok(session.engine.work.status);
  srv.sendAction("stop", "stop_work", {});
  await context("Stopped at");
  assert.equal((await session.ipc.getSnapshot()).gameSpeed, 4);
  assert.ok((await session.motor.actionsSince(mark)).some(e => e.action === "staffsetpatrolarea"));
  assert.ok(!(await session.motor.uiState())?.tool);
  console.log("Patrol stopped and previous speed restored.");
} finally {
  await session.close();
  await srv.close();
}
