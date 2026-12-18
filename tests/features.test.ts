import test from "node:test";
import assert from "node:assert/strict";
import { type LoadedObjectSummary, type SceneryFeature, type TileSummary } from "@neuro-coaster/protocol";
import { listAvailableSceneryStyles, planDecorateArea } from "../packages/orchestrator/src/solver/scenery.ts";
import { signNameCall } from "../packages/orchestrator/src/solver/features.ts";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

const statue: LoadedObjectSummary = { type: "large_scenery", name: "Statue", index: 1, identifier: "custom.statue",
  price: 100, flags: 1, availableToBuild: true, isSign: false,
  footprint: [0, 32, 64].map(x => ({ x, y: 0, z: 0, zClearance: 32 })) };
const opts = { targetType: "zone", targetId: 1, style: "landmarks", density: "lush", features: [statue] } as const;
function fixture() {
  const grid = makeParkGrid(32,32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "Walk", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 1, trafficScore: 0 }];
  const set = (x: number, y: number, props: Partial<TileSummary>) => grid.applyTiles([{ ...grid.get(x,y)!, ...props }]);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) set(x,y,{ owned: x === 16 && y >= 16 && y <= 18 });
  return { set, plan: (changes = {}) => planDecorateArea(grid, [], [], world, { ...opts, ...changes }) };
}

test("landmarks rotate every tile and reject blocked, uneven or reserved footprints", () => {
  const { set, plan } = fixture();
  const build = plan();
  assert.equal(build.steps.length, 1);
  assert.equal(build.steps[0]!.call.args.direction, 3);
  assert.deepEqual(build.tiles, [16,17,18].map(y => ({ x: 16, y })));
  assert.equal(plan({ context: { keepClear: new Set(["16,18"]), inspect: () => ({ visible: 0 }) } }).steps.length, 0);
  set(16,17,{ surfaceZ: 120 });
  assert.equal(plan().steps.length, 0);
  set(16,17,{ surfaceZ: 112, hasScenery: true });
  assert.equal(plan().steps.length, 0);
  assert.equal(listAvailableSceneryStyles([], [], [], [{ ...statue, availableToBuild: false }]).length, 0);
  assert.deepEqual(listAvailableSceneryStyles([], [], [], [statue, { ...statue, isSign: true }]), ["landmarks","signs"]);
});

test("banners require connected path edges and leave no-entry signs alone", () => {
  const { set, plan } = fixture();
  const banner = { ...statue, type: "banner", name: "Sign" };
  const job = { style: "banners", features: [banner] };
  const path = { hasPath: true, pathZ: 144 };
  set(16,16, { ...path, pathEdges: 2 });
  set(16,17, { ...path, pathEdges: 0 });
  assert.equal(plan(job).steps.length, 0);
  set(16,17, { ...path, pathEdges: 8 });
  const add = plan(job);
  assert.equal(add.steps[0]!.call.args.z, 144);
  const feature: SceneryFeature = { type: "banner", x: 16, y: 16, object: 1, direction: 1, z: 160,
    primaryColour: 0, secondaryColour: 0, tertiaryColour: 0, bannerId: 0, owned: true, noEntry: true };
  set(16,16, { features: [feature] });
  assert.equal(plan({ ...job, mode: "remove" }).steps.length, 0);
  assert.equal(plan({ ...job, mode: "restyle", signText: "Open" }).steps.length, 0);
});

test("live landmarks, freestanding signs, scrolling walls and path banners preserve the park", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-features", ipcPort: 19779, hostPort: 11779 }, async ({ session }) => {
    const { engine, world, ipc } = session;
    const view = await engine.refreshWorld();
    const read = async () => {
      const grid = await world.getGrid();
      const features: SceneryFeature[] = [];
      let parts = 0;
      for (let x = 0; x < grid.width; x++) for (let y = 0; y < grid.height; y++) {
        const t = grid.get(x,y)!;
        features.push(...(t.features ?? []));
        parts += t.spans?.filter(s => s.kind === "large_scenery").length ?? 0;
      }
      const paths = [...cleaningGraph(grid, view.rides)].map(([k,p]) => [k,p.queue,p.adjacent.map(a => [a.x,a.y])]);
      return { features, parts, paths, mine: features.filter(f => f.owned) };
    };
    const before = await read();
    assert.ok(before.paths.length);
    const job = { targetType: "entrance", density: "light", world: view } as const;
    const land = { ...job, style: "landmarks" };
    assert.equal((await engine.decorateArea({ ...land, budgetCapTenths: 1 })).ok, false);
    const add = await engine.decorateArea(land);
    assert.ok(add.ok, add.message);
    const built = await read();
    assert.equal(built.mine.length, 1);
    assert.ok(built.parts >= before.parts + 2);
    assert.equal((await engine.decorateArea(land)).ok, false);
    assert.ok((await engine.decorateArea({ ...land, mode: "remove" })).ok);
    assert.deepEqual(await read(), before);
    for (const type of ["large_scenery", "banner", "wall"]) {
      const sign = { ...job, style: type === "banner" ? "banners" : "signs" };
      const placed = await engine.decorateArea({ ...sign, layout: type === "wall" ? "border" : "auto",
        signText: "Welcome!", colorTheme: "wood" });
      assert.ok(placed.ok, type + " " + placed.message);
      const state = await read();
      assert.deepEqual(state.paths, before.paths);
      assert.equal(state.mine.length, 1);
      const f = state.mine[0]!;
      assert.equal(f.type, type);
      assert.equal(f.text, "Welcome!");
      assert.ok(!f.noEntry);
      assert.ok((await engine.decorateArea({ ...sign, mode: "restyle", signText: "Enjoy the ride!" })).ok);
      const stale = await ipc.executeBatch([signNameCall(f, "Old text")], true);
      assert.equal(stale.results[0]?.ok, false);
      assert.ok((await engine.decorateArea({ ...sign, mode: "recolor", colorTheme: "neon" })).ok);
      const updated = (await read()).mine[0]!;
      assert.equal(updated.text, "Enjoy the ride!");
      assert.notEqual(updated.primaryColour, f.primaryColour);
      assert.ok((await engine.decorateArea({ ...sign, mode: "remove" })).ok);
      assert.deepEqual(await read(), before);
    }
  });
});
