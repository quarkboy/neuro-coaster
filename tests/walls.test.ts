import test from "node:test";
import assert from "node:assert/strict";
import { DIR_DELTAS, type LoadedObjectSummary, type TileSummary, type WallSummary } from "@neuro-coaster/protocol";
import { planDecorateArea, listAvailableSceneryStyles } from "../packages/orchestrator/src/solver/scenery.ts";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

const fence: LoadedObjectSummary = { type: "wall", identifier: "rct2.scenery_wall.wfw1", name: "Wooden Fence",
  index: 1, height: 16, flags: 1, availableToBuild: true, isSign: false, price: 40 };
const opts = { targetType: "zone", targetId: 1, density: "medium", style: "fences", walls: [fence] } as const;
const wall: WallSummary = { object: 1, direction: 1, z: 112, owned: true, primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 };
function fixture() {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "Walk", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 1, trafficScore: 0 }];
  const set = (x: number, y: number, props: Partial<TileSummary>) => grid.applyTiles([{ ...grid.get(x,y)!, ...props }]);
  for (let y = 0; y < 32; y++) if (Math.abs(y - 16) > 1) {
    for (let x = 0; x < 32; x++) set(x,y,{ owned: false });
  }
  for (let x = 14; x <= 18; x++) set(x,16,{ hasPath: true, pathZ: 112, pathEdges: 5 });
  return { grid, set, plan: (changes = {}) => planDecorateArea(grid, [], [], world, { ...opts, ...changes }) };
}

test("border styles require researched wall metadata and exclude signs and doors", () => {
  for (const change of [{ flags: 16 }, { isSign: undefined }, { availableToBuild: false }])
    assert.deepEqual(listAvailableSceneryStyles([], [], [{ ...fence, ...change }]), []);
  assert.deepEqual(listAvailableSceneryStyles([], [], [{ ...fence, isSign: true }]), ["signs"]);
  assert.deepEqual(listAvailableSceneryStyles([], [], [fence, { ...fence, identifier: "custom.h", name: "Hedge" },
    { ...fence, identifier: "custom.w", name: "Brick Wall" }]), ["fences", "hedges", "walls"]);
});

test("continuous fence runs leave one path side open and count existing segments on repeat jobs", () => {
  const { plan, set } = fixture();
  const first = plan();
  assert.equal(first.steps.length, 5);
  assert.deepEqual(first.steps.map(s => s.tile!.x), [14,15,16,17,18]);
  for (const s of first.steps) {
    assert.equal(s.call.args.edge, 1);
    assert.equal(s.tile!.y, 15);
    set(s.tile!.x, 15, { walls: [wall], wallEdges: 2 });
  }
  assert.equal(plan().steps.length, 0);
  assert.equal(plan({ density: "lush" }).steps.length, 0);
  set(14,15,{ walls: [{ ...wall, owned: false }] });
  const remove = plan({ mode: "remove" });
  assert.equal(remove.steps.length, 4);
  assert.ok(remove.steps.every(s => s.call.expectedWall?.owned && s.tile!.x !== 14));
});

test("borders respect sloped land, reverse-side walls, entrances, reservations and path exits", () => {
  const { plan, set } = fixture();
  set(14,15,{ slope: 1 });
  set(15,16,{ walls: [{ ...wall, direction: 3, owned: false }] });
  set(16,15,{ hasEntrance: true });
  set(17,16,{ pathEdges: 13 });
  const context = { keepClear: new Set(["18,15"]) };
  const run = plan({ context, walls: [{ ...fence, flags: 5 }] });
  assert.ok(run.steps.length);
  assert.ok(run.steps.every(s => s.tile!.y !== 15));
  assert.equal(plan({ placement: "stacked" }).steps.length, 0);
});

test("live borders preserve paths and pre-existing walls, and reject stale edits", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-walls", ipcPort: 19777, hostPort: 11777 }, async ({ session }) => {
    const { engine, world, ipc } = session;
    const view = await engine.refreshWorld();
    const job = { targetType: "entrance", style: "fences", density: "medium", world: view } as const;
    const read = async () => {
      const grid = await world.getGrid();
      const walls = [];
      for (let x = 0; x < grid.width; x++) for (let y = 0; y < grid.height; y++) {
        for (const w of grid.get(x,y)?.walls ?? []) walls.push({ x,y,w });
      }
      const paths = [...cleaningGraph(grid, view.rides)].map(([k,p]) => [k,p.queue,p.adjacent.map(a => [a.x,a.y])]);
      return { grid, walls, paths };
    };
    const before = await read();
    assert.ok(before.paths.length);
    assert.equal((await engine.decorateArea({ ...job, budgetCapTenths: 1 })).ok, false);
    const built = await engine.decorateArea({ ...job, colorTheme: "wood" });
    assert.ok(built.ok, built.message);
    const after = await read();
    assert.deepEqual(after.paths, before.paths);
    const placed = after.walls.filter(p => p.w.owned);
    assert.ok(placed.length && placed.length <= 20);
    for (const { x,y,w } of placed) {
      const { dx,dy } = DIR_DELTAS[w.direction]!;
      const n = after.grid.get(x+dx,y+dy)!;
      assert.ok(!after.grid.get(x,y)!.hasPath && !n.hasEntrance);
      if (n.hasPath) assert.equal(n.pathEdges & (1 << (w.direction ^ 2)), 0);
    }
    const paint = await engine.decorateArea({ ...job, mode: "recolor", colorTheme: "neon" });
    assert.ok(paint.ok, paint.message);
    const { x,y,w } = placed[0]!;
    const stale = await ipc.executeBatch([{ action: "wallremove", expectedWall: w,
      args: { x: x*32, y: y*32, z: w.z, direction: w.direction } }], true);
    assert.equal(stale.results[0]?.ok, false);
    assert.ok((await engine.decorateArea({ ...job, mode: "remove" })).ok);
    assert.deepEqual((await read()).walls, before.walls);
  });
});
