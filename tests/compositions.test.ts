import test from "node:test";
import assert from "node:assert/strict";
import { SmallSceneryFlag, type SceneryFeature, type LoadedObjectSummary } from "@neuro-coaster/protocol";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { planDecorateArea } from "../packages/orchestrator/src/solver/scenery.ts";
import { validateDecorations } from "../packages/orchestrator/src/director/live/decoration-budget.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("a plaza shares one quote, tile reservations and density limit across categories", async () => {
  const grid = makeParkGrid(32,32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "Walk", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 1, trafficScore: 0 }];
  for (let x = 8; x <= 24; x++) {
    grid.applyTiles([{ ...grid.get(x,16)!, hasPath: true, pathEdges: 5, pathZ: 112 }]);
  }
  const tree: LoadedObjectSummary = { type: "small_scenery", name: "Tree", identifier: "custom.tree",
    availableToBuild: true, index: 1, height: 16, flags: SmallSceneryFlag.IS_TREE | SmallSceneryFlag.FULL_TILE };
  const statue = { ...tree, type: "large_scenery", identifier: "custom.statue", name: "Statue", flags: 1,
    isSign: false, footprint: [0,32,64].map(x => ({ x, y: 0, z: 0, zClearance: 32 })) };
  const fence = { ...tree, name: "Fence", type: "wall", identifier: "custom.fence", flags: 0, isSign: false };
  const cost = (name: string) => name === "largesceneryplace" ? 300 : 50;
  const plan = (budget: number) => validateDecorations({
    async queryBatch(calls) {
      return { results: calls.map(c => ({ ok: true, cost: cost(c.action), error: 0 })) };
    },
  }, budget, accept => planDecorateArea(grid, [tree], [], world, { targetType: "zone", targetId: 1,
    style: "auto", density: "light", layout: "plaza", walls: [fence], features: [statue], accept }));
  const rich = await plan(1000);
  assert.deepEqual(new Set(rich.steps.map(s => s.call.action)), new Set(["largesceneryplace","smallsceneryplace","wallplace"]));
  assert.ok(rich.steps.length <= 10);
  assert.equal(rich.tiles.length, rich.steps.length + 2);
  assert.equal(new Set(rich.tiles.map(t => t.x + "," + t.y)).size, rich.tiles.length);
  for (const budget of [0, 50, 250, 300, 350, 500]) {
    const cheap = await plan(budget);
    assert.ok(cheap.steps.reduce((n, s) => n + cost(s.call.action), 0) <= budget);
    if (budget >= 50) assert.ok(cheap.steps.length);
    if (budget < 300) assert.ok(!cheap.steps.some(s => s.call.action === "largesceneryplace"));
  }
});

test("live compositions label only signs, keep paths open and clean up every category", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-compositions", ipcPort: 19780, hostPort: 11780 }, async ({ session }) => {
    const { engine, world } = session;
    const view = await engine.refreshWorld();
    const before = (await world.getGrid()).getReachablePathTiles().map(t => [t.x,t.y]);
    const job = { targetType: "entrance", style: "auto", world: view } as const;
    for (const layout of ["plaza","garden","promenade"] as const) {
      const result = await engine.decorateArea({ ...job, layout, density: "light", colorTheme: "pastel",
        signText: "Meet me here", budgetCapTenths: 2500 });
      assert.ok(result.ok, result.message);
      let grid = await world.getGrid();
      assert.deepEqual(grid.getReachablePathTiles().map(t => [t.x,t.y]), before);
      const owned = () => {
        const signs: SceneryFeature[] = [], props = [], walls = [];
        for (let x = 0; x < grid.width; x++) for (let y = 0; y < grid.height; y++) {
          const t = grid.get(x,y)!;
          walls.push(...(t.walls ?? []).filter(w => w.owned));
          props.push(...(t.decorations ?? []));
          for (const f of t.features ?? []) if (f.owned) {
            if (f.bannerId !== undefined) signs.push(f);
            else props.push(f);
          }
        }
        return { signs, props, walls };
      };
      const { signs, props, walls } = owned();
      assert.equal(signs.length, 1);
      assert.equal(signs[0]!.text, "Meet me here");
      assert.ok(walls.length && props.length);
      assert.ok((await engine.decorateArea({ ...job, mode: "remove", density: "lush" })).ok);
      grid = await world.getGrid();
      assert.deepEqual(owned(), { signs: [], walls: [], props: [] });
    }
  });
});
