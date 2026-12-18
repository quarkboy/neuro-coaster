import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pointKey, PatrolAreaMode, type EngineActionCall } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { staffCountError } from "../packages/orchestrator/src/director/engine.ts";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("crew size is bounded and only applies to automatic handyman hires", () => {
  for (const count of [0, -1, 1.5, 9]) assert.ok(staffCountError("hire_handyman", count));
  assert.ok(staffCountError("hire_handyman", 2, 1));
  assert.ok(staffCountError("hire_cleanup", 2));
  assert.ok(staffCountError("hire_mechanic", 2));
  assert.equal(staffCountError("hire_handyman", 8), undefined);
  assert.equal(staffCountError("hire_handyman", undefined, 1), undefined);
});

test("Lucky Lake hires the crew before painting and assigns even partial hires", needsGame(), async () => {
  await withLiveDirector({
    userDir: "run/test-crew-lake",
    ipcPort: 18451,
    hostPort: 18452,
    scenarioPath: path.join(loadConfig().rct2DataPath, "Scenarios", "Lucky Lake.SC6"),
  }, async ({ session, srv }) => {
    const { ipc } = session;
    const execute = ipc.executeBatch.bind(ipc);
    const log: EngineActionCall[] = [];
    // Replay the Lucky Lake threshold crossings while the real crew is being
    // painted. Only the director's observations change, never the game state.
    const refresh = session.engine.refreshWorld.bind(session.engine);
    let rating: number | undefined;
    session.engine.refreshWorld = async () => {
      const w = await refresh();
      if (rating !== undefined) {
        w.snapshot.rating = rating;
        if (w.sanitation) w.sanitation.persistent = 49;
        w.guests.litter = Array.from({ length: 66 }, () => ({ x: 5, y: 8 }));
      }
      return w;
    };
    let replayed = false;
    let refuseSecond = false;
    ipc.executeBatch = async (calls, stop) => {
      log.push(...calls);
      if (!replayed && calls[0]?.action === "staffsetpatrolarea") {
        replayed = true;
        for (rating of [675, 700, 692, 704, 688]) await session.director.checkWorldTriggers();
        rating = undefined;
      }
      if (refuseSecond && calls[0]?.action === "staffhire") {
        assert.equal(calls.length, 3);
        assert.notEqual(stop, false);
        const partial = await execute(calls.slice(0, 1), stop);
        partial.results.push({ ok: false, error: 1, errorMessage: "Staff limit", cost: 0 });
        return partial;
      }
      return execute(calls, stop);
    };
    const workers = async () => (await ipc.getStaff()).filter(s => s.staffType === "handyman");
    const initial = await workers();
    const idx = srv.frames.length;
    srv.sendAction("crew", "manage_staff", { action: "hire_handyman", count: 3 });
    await srv.waitForFrame(
      f => f.command === "context" && String(f.data?.message).includes("Hired 3 handymen"),
      idx, 30_000,
    );
    await srv.waitForReady(idx);
    assert.ok(replayed);
    const feedback = srv.frames.slice(idx).map(f => f.data?.message).join("\n");
    assert.match(feedback, /Rating fell below 700/);
    assert.doesNotMatch(feedback, /Patrol update incomplete|Maintenance interrupted/);
    const staff = await workers();
    assert.equal(staff.length, initial.length + 3);
    const relevant = log.filter(c => c.action === "staffhire" || c.action === "staffsetpatrolarea");
    assert.deepEqual(relevant.slice(0, 3).map(c => c.action), Array(3).fill("staffhire"));
    assert.ok(relevant.length > 3);
    assert.ok(relevant.slice(3).every(c => c.action === "staffsetpatrolarea" && c.args.mode === PatrolAreaMode.SET));
    const graph = cleaningGraph(await session.world.getGrid(), await ipc.getRides());
    const tiles = staff.flatMap(s => (s.patrol ?? []).map(pointKey));
    assert.equal(tiles.length, graph.size);
    assert.deepEqual(new Set(tiles), new Set(graph.keys()));

    refuseSecond = true;
    const result = await session.engine.manageStaff({ action: "hire_handyman", count: 3 });
    assert.equal(result.ok, false);
    assert.match(result.message, /Hired 1 of 3 handymen/);
    const after = await workers();
    assert.equal(after.length, staff.length + 1);
    assert.ok(after.every(s => s.patrol?.length));
  });
});
