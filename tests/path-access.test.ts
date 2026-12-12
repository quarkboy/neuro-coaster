import assert from "node:assert/strict";
import test from "node:test";
import type { SceneryFeature } from "@neuro-coaster/protocol";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { pathAccess } from "../packages/orchestrator/src/world/path-access.ts";
import { guestEdgeOpen } from "../packages/orchestrator/src/world/tile-grid.ts";
import { ParkWork, WorkStopped } from "../packages/orchestrator/src/director/live/work.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";

function midway() {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles(Array.from({ length: 24 }, (_, i) => ({
    ...grid.get(i+1, 8)!, hasPath: true, isParkEntrance: !i, pathEdges: 5, pathZ: 112,
  })));
  return grid;
}
const sign: SceneryFeature = { x: 7, y: 8, type: "banner", owned: false, direction: 2, object: 1,
  z: 128, noEntry: true, primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 };

test("one-way signs affect guest access by direction and height, retaining physical access", () => {
  const grid = midway();
  const all = cleaningGraph(grid, []).size;
  const t = grid.get(7,8)!;
  grid.applyTiles([{ ...t, features: [sign] }]);
  assert.equal(cleaningGraph(grid, []).size, all-17);
  assert.equal(cleaningGraph(grid, [], undefined, true).size, all);
  assert.ok(guestEdgeOpen(grid.get(8,8)!, grid.get(8,8)!, 0));
  assert.equal(pathAccess(grid, []).signed.length, 0);
  for (const changed of [{direction: 0}, {noEntry: false}, {z: 192}]) {
    grid.applyTiles([{ ...t, upperPaths: [{ ...t, pathZ: 176 }], features: [{ ...sign, ...changed }] }]);
    assert.equal(cleaningGraph(grid, []).size, all);
  }
  grid.applyTiles([{ ...t, hasPath: false }]);
  assert.equal(cleaningGraph(grid, []).size, all-18);
  assert.equal(pathAccess(grid, []).physical, all-18);
});

test("a destination at the end of a long path prevents detour closure", () => {
  const grid = midway();
  assert.equal(pathAccess(grid, []).detours.length, 1);
  grid.applyTiles([{ ...grid.get(24,9)!, hasEntrance: true }]);
  assert.equal(pathAccess(grid, []).detours.length, 0);
});

test("work stops at a checkpoint and preserves external speed changes", async () => {
  const work = new ParkWork();
  let speed = 4;
  const client = {
    getSnapshot: () => ({ gameSpeed: speed, paused: false }),
    executeBatch: (calls: {args: {speed: number}}[]) => {
      speed = calls[0].args.speed;
      return {results:[{ok:true}]};
    },
  } as unknown as Parameters<ParkWork["run"]>[0];
  assert.equal(work.stop().ok, false);
  await work.run(client, "Test", async () => assert.equal(speed,4));
  work.slow = () => true;
  await assert.rejects(work.run(client, "Test", async () => {
    assert.equal(speed,1);
    work.checkpoint("First stroke");
    assert.ok(work.stop().ok);
    work.checkpoint("Second stroke");
  }), WorkStopped);
  assert.equal(speed,4);
  assert.equal(work.status,"");
  await work.run(client, "Next", async () => { work.checkpoint("Painting"); speed = 2; });
  assert.equal(speed,2);
});

test("Crazy Castle closes and reopens a multi-entry loop through the SDK with matching cleaning coverage", async () => {
  await withLiveDirector({ userDir:"run/test-path-access", ipcPort:21634, hostPort:11634 }, async ({ session, srv }) => {
    const {engine} = session;
    await engine.setPaused(false);
    assert.ok((await engine.manageStaff({ action: "hire_handyman" })).ok);
    const before = await engine.listPaths();
    const route = before.detours[0];
    assert.ok(route.count > 100 && route.gates.length > 1);
    const start = srv.frames.length;
    srv.sendAction("survey", "inspect_park", {topic:"paths"});
    await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes(route.id), start);
    srv.sendAction("close", "manage_paths", {action:"close", id:route.id});
    await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Placed no-entry signs"), start, 15000);
    const after = await engine.listPaths();
    assert.equal(after.active, before.active - route.count);
    assert.equal(after.physical,before.active);
    assert.equal(after.signed.length,route.gates.length);
    const rebalance = () => engine.manageStaff({ action: "rebalance_cleaners" });
    assert.ok((await rebalance()).ok);
    const restricted = await engine.refreshWorld();
    assert.equal(restricted.cleaning?.total, after.active);
    assert.equal(restricted.cleaning?.covered, after.active);
    assert.equal(restricted.staff.find(s => s.staffType === "handyman")?.patrol?.length, after.active);
    assert.equal((await engine.managePaths("close",route.id)).ok,false);
    for (const f of after.signed) assert.ok((await engine.managePaths("reopen",String(f.bannerId))).ok);
    assert.equal((await engine.listPaths()).active,before.active);
    assert.ok((await rebalance()).ok);
    assert.equal((await engine.refreshWorld()).cleaning?.covered,before.active);
  });
});
