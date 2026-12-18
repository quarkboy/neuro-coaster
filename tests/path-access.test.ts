import assert from "node:assert/strict";
import test from "node:test";
import { tileToWorld, type EngineActionCall, type SceneryFeature } from "@neuro-coaster/protocol";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { pathAccess } from "../packages/orchestrator/src/world/path-access.ts";
import { guestEdgeOpen } from "../packages/orchestrator/src/world/tile-grid.ts";
import { ParkWork, WorkStopped } from "../packages/orchestrator/src/director/live/work.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

function midway() {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles(
    Array.from({ length: 24 }, (_, i) => ({
      ...grid.get(i + 1, 8)!,
      hasPath: true,
      isParkEntrance: !i,
      pathEdges: 5,
      pathZ: 112,
    })),
  );
  return grid;
}
const sign: SceneryFeature = {
  x: 7,
  y: 8,
  type: "banner",
  owned: false,
  direction: 2,
  object: 1,
  z: 128,
  noEntry: true,
  primaryColour: 0,
  secondaryColour: 0,
  tertiaryColour: 0,
};

test("one-way signs affect guest access by direction and height, retaining physical access", () => {
  const grid = midway();
  const all = cleaningGraph(grid, []).size;
  const t = grid.get(7, 8)!;
  grid.applyTiles([{ ...t, features: [sign] }]);
  assert.equal(cleaningGraph(grid, []).size, all - 17);
  assert.equal(cleaningGraph(grid, [], undefined, true).size, all);
  assert.ok(guestEdgeOpen(grid.get(8, 8)!, grid.get(8, 8)!, 0));
  assert.equal(pathAccess(grid, []).signed.length, 0);
  for (const changed of [{ direction: 0 }, { noEntry: false }, { z: 192 }]) {
    grid.applyTiles([{ ...t, upperPaths: [{ ...t, pathZ: 176 }], features: [{ ...sign, ...changed }] }]);
    assert.equal(cleaningGraph(grid, []).size, all);
  }
  grid.applyTiles([{ ...t, hasPath: false }]);
  assert.equal(cleaningGraph(grid, []).size, all - 18);
  assert.equal(pathAccess(grid, []).physical, all - 18);
});

test("a destination at the end of a long path prevents detour closure", () => {
  const grid = midway();
  assert.equal(pathAccess(grid, []).detours.length, 1);
  grid.applyTiles([{ ...grid.get(24, 9)!, hasEntrance: true }]);
  assert.equal(pathAccess(grid, []).detours.length, 0);
});

test("work stops at a checkpoint and preserves external speed changes", async () => {
  const work = new ParkWork();
  let speed = 4;
  const client = {
    getSnapshot: () => ({ gameSpeed: speed, paused: false }),
    executeBatch: (calls: { args: { speed: number } }[]) => {
      speed = calls[0].args.speed;
      return { results: [{ ok: true }] };
    },
  } as unknown as Parameters<ParkWork["run"]>[0];
  assert.equal(work.stop().ok, false);
  await work.run(client, "Test", async () => assert.equal(speed, 4));
  work.slow = () => true;
  await assert.rejects(
    work.run(client, "Test", async () => {
      assert.equal(speed, 1);
      work.checkpoint("First stroke");
      assert.ok(work.stop().ok);
      work.checkpoint("Second stroke");
    }),
    WorkStopped,
  );
  assert.equal(speed, 4);
  assert.equal(work.status, "");
  await work.run(client, "Next", async () => {
    work.checkpoint("Painting");
    speed = 2;
  });
  assert.equal(speed, 2);
});

test("Crazy Castle closes and reopens a multi-entry loop through the SDK with matching cleaning coverage", needsGame(), async () => {
  await withLiveDirector(
    { userDir: "run/test-path-access", ipcPort: 21634, hostPort: 11634 },
    async ({ session, srv }) => {
      const { engine } = session;
      await engine.setPaused(false);
      assert.ok((await engine.manageStaff({ action: "hire_handyman" })).ok);
      const before = await engine.listPaths();
      const route = before.detours[0];
      assert.ok(route.count > 100 && route.gates.length > 1);
      const start = srv.frames.length;
      srv.sendAction("survey", "inspect_park", { topic: "paths" });
      await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes(route.id), start);
      srv.sendAction("close", "manage_paths", { action: "close", id: route.id });
      await srv.waitForFrame(
        (f) => f.command === "context" && String(f.data?.message).includes("Placed no-entry signs"),
        start,
        15000,
      );
      const after = await engine.listPaths();
      assert.equal(after.active, before.active - route.count);
      assert.equal(after.closures[0]?.id, route.id);
      assert.equal((await engine.managePaths("remove", route.id)).ok, false);
      assert.equal(after.junctions, before.junctions - route.junctions);
      assert.equal(after.physical, before.active);
      assert.equal(after.signed.length, route.gates.length);
      const rebalance = () => engine.manageStaff({ action: "rebalance_cleaners" });
      assert.ok((await rebalance()).ok);
      const restricted = await engine.refreshWorld();
      assert.equal(restricted.cleaning?.total, after.active);
      assert.equal(restricted.cleaning?.covered, after.active);
      assert.equal(restricted.staff.find((s) => s.staffType === "handyman")?.patrol?.length, after.active);
      assert.equal((await engine.managePaths("close", route.id)).ok, false);
      assert.ok((await engine.managePaths("reopen", route.id)).ok);
      assert.equal((await engine.listPaths()).closures.length, 0);
      assert.equal((await engine.managePaths("reopen", route.id)).ok, false);
      assert.ok((await engine.managePaths("close", route.id)).ok);
      for (const f of (await engine.listPaths()).signed)
        assert.ok((await engine.managePaths("reopen", String(f.bannerId))).ok);
      assert.equal((await engine.listPaths()).active, before.active);
      assert.ok((await rebalance()).ok);
      assert.equal((await engine.refreshWorld()).cleaning?.covered, before.active);
    },
  );
});

test("a connected plaza can be set aside while keeping the shop approach open", () => {
  const grid = midway();
  grid.applyTiles([{ ...grid.get(10, 8)!, pathEdges: 15 }]);
  for (let y = 9; y <= 16; y++)
    for (let x = 8; x <= 13; x++) {
      grid.applyTiles([{ ...grid.get(x, y)!, hasPath: true, pathEdges: 15, pathZ: 112 }]);
    }
  const shop = { classification: "stall", stations: [{ x: 24 * 32, y: 9 * 32, z: 112 }] } as Parameters<
    typeof pathAccess
  >[1][number];
  const { detours, junctions } = pathAccess(grid, [shop]);
  assert.equal(detours.length, 1);
  assert.equal(detours[0].count, 48);
  assert.deepEqual(detours[0].gates, [{ x: 10, y: 8, z: 112, direction: 1 }]);
  assert.equal(detours[0].junctions, junctions);
  // A live queue opening onto the plaza must retain its way to the gate.
  grid.applyTiles([{ ...grid.get(10, 17)!, hasPath: true, pathIsQueue: true, pathZ: 112, pathEdges: 15 }]);
  assert.ok(pathAccess(grid, [shop]).detours.every((d) => d.count < 48));
});

test("a queue on another deck cannot create a junction or a shortcut", () => {
  const grid = midway();
  const t = grid.get(14, 8)!;
  grid.applyTiles([
    { ...t, upperPaths: [{ ...t, pathIsQueue: true, pathZ: 176, pathEdges: 10 }] },
    { ...grid.get(24, 9)!, hasEntrance: true },
  ]);
  const report = pathAccess(grid, []);
  assert.equal(report.junctions, 0);
  assert.equal(report.detours.length, 0);
});

test("signs cannot cut an existing guest's only return via a one-way loop", () => {
  const grid = midway();
  // Guests walking east can return only along the southern side of the loop.
  for (let x = 5; x <= 24; x++) {
    grid.applyTiles([{ ...grid.get(x, 9)!, pathZ: 112, hasPath: true, pathEdges: x === 5 || x === 24 ? 15 : 5 }]);
  }
  for (const x of [5, 24]) grid.applyTiles([{ ...grid.get(x, 8)!, pathEdges: 15 }]);
  grid.applyTiles([
    { ...grid.get(7, 8)!, features: [{ ...sign, direction: 0 }] },
    { ...grid.get(24, 7)!, hasEntrance: true },
  ]);
  assert.equal(pathAccess(grid, []).detours.length, 0);
});

test("a signed branch remains reversible when newly furnished or needed by a ride", async () => {
  const { planRemoval } = await import("../packages/orchestrator/src/solver/path-removal.ts");
  const grid = midway();
  const route = pathAccess(grid, []).detours[0]!;
  const gate = route.gates[0]!;
  const posted = { ...sign, ...gate, z: gate.z + 16, owned: true, bannerId: 4 };
  grid.applyTiles([{ ...grid.get(gate.x, gate.y)!, features: [posted] }]);
  const order = planRemoval(grid, [], route.id, [posted]);
  assert.equal(order?.length, route.count);
  assert.equal(order![0].x, 24);
  assert.equal(order!.at(-1)!.x, gate.x + 1);
  grid.applyTiles([{ ...grid.get(20, 8)!, pathHasAddition: true }]);
  assert.equal(planRemoval(grid, [], route.id, [posted]), undefined);
  grid.applyTiles([
    { ...grid.get(20, 8)!, pathHasAddition: false },
    { ...grid.get(24, 9)!, hasEntrance: true },
  ]);
  assert.equal(planRemoval(grid, [], route.id, [posted]), undefined);
  assert.equal(grid.get(gate.x, gate.y)?.features?.[0].noEntry, true);
});

test("navigation monitoring checks for displaced complaints and corrects for attendance", async () => {
  const { worsened } = await import("../packages/orchestrator/src/director/live/paths.ts");
  const before = { nearby: 12, lost: 20, total: 100 };
  assert.equal(worsened(before, { nearby: 1, lost: 30, total: 100 }), true);
  assert.equal(worsened(before, { nearby: 20, lost: 15, total: 100 }), true);
  assert.equal(worsened(before, { nearby: 4, lost: 30, total: 200 }), false);
});

test("the brief waits for a week and retires stale closure warnings", async () => {
  const { pathWarning } = await import("../packages/orchestrator/src/director/live/paths.ts");
  const { makeStubWorld } = await import("./helpers/stub-engine.ts");
  const grid = midway();
  const posted = { ...sign, owned: true, bannerId: 5 };
  grid.applyTiles([{ ...grid.get(7, 8)!, features: [posted] }]);
  const history = new Map([
    ["D1", { signs: [posted], park: "Test", tick: 10, cells: ["1,1"], before: { lost: 1, total: 100, nearby: 1 } }],
  ]);
  const guests = { ...makeStubWorld().guests, lostCount: 18, totalInPark: 100 };
  assert.equal(pathWarning(history, grid, "Test", 4105, guests), undefined);
  assert.match(pathWarning(history, grid, "Test", 4106, guests)!, /D1/);
  grid.applyTiles([{ ...grid.get(7, 8)!, features: [] }]);
  assert.equal(pathWarning(history, grid, "Test", 4200, guests), undefined);
  assert.equal(history.size, 0);
});

test("a passing worker allows a checked retry, but a changed site stops the removal", async () => {
  const { removeSection } = await import("../packages/orchestrator/src/director/live/path-edits.ts");
  const { PATH_OCCUPIED } = await import("@neuro-coaster/protocol");
  const grid = midway();
  const route = pathAccess(grid, []).detours[0]!;
  const gate = route.gates[0]!;
  const posted = { ...sign, ...gate, z: gate.z + 16, owned: true, bannerId: 4 };
  grid.applyTiles([{ ...grid.get(gate.x, gate.y)!, features: [posted] }]);
  const seen: number[] = [];
  const presented: EngineActionCall[] = [];
  let cleared = 0;
  const context = {
    world: { getGrid: async () => grid, markDirty: () => {} },
    stage: {
      presentBuildStep: async ({call}: {call:EngineActionCall}) => presented.push(call),
      setHighlight: async (tiles:unknown[]) => {assert.deepEqual(tiles,[]); cleared++;},
    },
    client: {
      getRides: async () => [],
      queryBatch: async (calls: unknown[]) => ({ results: calls.map(() => ({ ok: true })) }),
      executeBatch: async ([call]: EngineActionCall[]) => {
        assert.equal(call,presented.at(-1));
        assert.equal(call.action,"footpathremove");
        assert.deepEqual(call.pathRemoval?.signs,[posted]);
        assert.ok(call.pathRemoval?.area.some(t=>t.x===24&&t.y===8&&t.z===112&&t.edges===5));
        seen.push(Number(call.args.x));
        if (seen.length === 2) return { completedCount: 1, results: [{ ok: true }] };
        return {
          completedCount: 0,
          results: [{ ok: false, errorMessage: seen.length === 1 ? PATH_OCCUPIED : "Build site reserved." }],
        };
      },
    },
  } as unknown as Parameters<typeof removeSection>[0];
  const result = await removeSection(context, route.id, [posted]);
  assert.equal(result.ok, false);
  assert.match(result.message, /Stopped after 1\/.*Signs retained.*reserved/);
  assert.deepEqual(seen, [tileToWorld(24), tileToWorld(24), tileToWorld(23)]);
  assert.equal(cleared,2);
  assert.equal(presented.length,2);
});

test("a long physical detour across a fence can be shortened without introducing a junction", async () => {
  const {exitLinks} = await import("../packages/orchestrator/src/solver/path-reconnect.ts");
  const grid = midway();
  const wall = {object:32,direction:2,z:112,owned:false,primaryColour:0,secondaryColour:0,tertiaryColour:0};
  const setPath = (x:number,y:number,pathEdges:number) =>
    grid.applyTiles([{...grid.get(x,y)!,hasPath:true,pathZ:112,pathEdges}]);
  setPath(5,8,7);
  setPath(6,8,1);
  setPath(7,8,4);
  setPath(24,8,3);
  for (let y=9;y<13;y++) for (const x of [5,24]) setPath(x,y,10);
  for(let x=5;x<=24;x++)setPath(x,13,x===5?12:x===24?9:5);
  grid.applyTiles([{...grid.get(6,8)!,walls:[wall],wallEdges:4}]);
  const inspect = () => exitLinks(grid,pathAccess(grid,[]).exitSteps,32);
  const link = inspect()[0];
  assert.ok(link && "from" in link && link.from-link.to>=24);
  assert.equal(link.target.x,6);
  assert.equal(exitLinks(grid,new Map([["6,8",4],["7,8",13]]),32).length,0);
  setPath(7,8,6);
  assert.equal(inspect().length,0);
  setPath(7,8,4);
  grid.applyTiles([{...grid.get(5,10)!,features:[{...sign,x:5,y:10,direction:1}]}]);
  assert.equal(inspect().length,0);
});

test("direct fence reconnection checks reservations, cost and identity before relaying the exact path", async () => {
  const { reconnect } = await import("../packages/orchestrator/src/director/live/path-edits.ts");
  const grid = midway();
  const target = { ...grid.get(6, 8)!, pathEdges: 1 };
  const other = { ...grid.get(7, 8)!, pathEdges: 4 };
  const wall = { object: 32, direction: 2, z: 112, owned: false, primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 };
  const link = { id: "test", target, other, direction: 2, from: 40, to: 5, fence: { ...wall, x: 6, y: 8 } };
  grid.applyTiles([{ ...target, walls: [wall], wallEdges: 4 }, other]);
  const edits: EngineActionCall[] = [];
  let reserved = true, charge = 0, cleared = 0;
  let shown: EngineActionCall | undefined;
  const context = {
    world: { getGrid: async () => grid, markDirty: () => {} },
    stage: {
      presentBuildStep: async ({ call }: { call: EngineActionCall }) => { shown = call; },
      setHighlight: async (tiles: unknown[]) => { assert.deepEqual(tiles, []); cleared++; },
    },
    client: {
      listReservations: async () => ({ reservations: reserved ? [{ tiles: [target] }] : [] }),
      queryBatch: async () => ({ results: [{ ok: true, cost: 0 }, { ok: true, cost: charge }] }),
      executeBatch: async ([call]: EngineActionCall[]) => {
        assert.equal(call, shown);
        edits.push(call);
        if (call.action === "wallremove") grid.applyTiles([{ ...target, walls: [], wallEdges: 0 }]);
        if (call.action === "footpathplace") grid.applyTiles([{ ...target, pathEdges: 5 }, { ...other, pathEdges: 5 }]);
        return { completedCount: 1, results: [{ ok: true, cost: 0 }] };
      },
    },
  } as unknown as Parameters<typeof reconnect>[0];
  assert.match((await reconnect(context, link)).message, /Reserved/);
  reserved = false;
  charge = 1;
  assert.match((await reconnect(context, link)).message, /charge/);
  assert.equal(edits.length, 0);
  charge = 0;
  const result = await reconnect(context, link);
  assert.ok(result.ok, result.message);
  assert.deepEqual(edits.map(e => e.action), ["wallremove", "footpathplace"]);
  assert.deepEqual(edits[0]!.openFence, wall);
  assert.equal(edits[1]!.relayEdges, 1);
  for (const {args} of edits) assert.deepEqual([args.x, args.y, args.z], [tileToWorld(6), tileToWorld(8), 112]);
  assert.equal(cleared, 2);
});

test("interrupt hints appear once per outer job and reconnect while progress continues", async t => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const work = new ParkWork();
  const messages: string[] = [];
  work.notify = message => messages.push(message);
  const client = {} as Parameters<ParkWork["run"]>[0];
  await work.run(client, "Rebalance", async () => {
    now += 3000;
    work.checkpoint("First");
    await work.run(client, "Paint", async () => {
      now += 10000;
      work.checkpoint("Second");
    });
    work.onReconnect();
    now += 10000;
    work.checkpoint("Third");
    work.stop();
    work.onReconnect();
  });
  work.onReconnect();
  await work.run(client, "Next", async () => {
    now += 3000;
    work.checkpoint("Fourth");
  });
  assert.deepEqual(messages.map(m => m.includes("stop_work")), [true, false, true, false, true]);
  assert.equal(messages[1], "Work: Second");
  assert.match(messages[2], /Second/);
});
