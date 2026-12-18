import assert from "node:assert/strict";
import test from "node:test";
import { PauseReminders } from "../packages/orchestrator/src/director/clock.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("pause reminders use real time, defer during decisions, cap at ten minutes and reset", () => {
  const reminders = new PauseReminders();
  let now = 1000;
  assert.equal(reminders.observe(true, true, now), false);
  for (const wait of [30, 60, 120, 240, 480, 600, 600]) {
    now += wait * 1000;
    assert.equal(reminders.observe(true, true, now - 1), false);
    assert.equal(reminders.observe(true, false, now), false);
    assert.equal(reminders.observe(true, true, now), true);
  }
  assert.equal(reminders.observe(false, true, now), false);
  assert.equal(reminders.observe(true, true, now), false);
  assert.equal(reminders.observe(true, true, now + 30000), true);
});

test("live SDK simulation multipliers match the OpenRCT2 clock, including pause and resume", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-game-clock", ipcPort: 18743, hostPort: 18744 }, async ({ session, srv }) => {
    let seq = 0;
    for (const [multiplier, level] of [[2,2],[4,3],[8,4],[0,4],[1,1]]) {
      const idx = srv.frames.length;
      const id = "speed-" + ++seq;
      srv.sendAction(id, "set_game_speed", { multiplier });
      const ack = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, idx);
      assert.equal(ack.data?.success, true);
      await srv.waitForReady(idx, 10000);
      const state = await session.ipc.getSnapshot();
      assert.equal(state.gameSpeed, level);
      assert.equal(state.paused, multiplier === 0);
      assert.ok(srv.frames.slice(idx).some(f => f.data?.message ===
        (multiplier ? "Game speed: " + multiplier + "×." : "Game speed: Paused (8×).")));
    }
  });
});
