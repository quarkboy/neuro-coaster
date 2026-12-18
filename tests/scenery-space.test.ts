import test from "node:test";
import assert from "node:assert/strict";
import {
  SmallSceneryFlag as F, sceneryGround, sceneryShape, encodeMapTiles, decodeMapTiles,
  type LoadedObjectSummary, type TileSpan, type TileSummary,
} from "@neuro-coaster/protocol";
import { planDecorateArea } from "../packages/orchestrator/src/solver/scenery.ts";
import { sceneryPoses, overlap } from "../packages/orchestrator/src/solver/scenery-space.ts";
import { validateDecorations } from "../packages/orchestrator/src/director/live/decoration-budget.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

const shrub: LoadedObjectSummary = {
  identifier: "custom.bush", type: "small_scenery", name: "Bush", availableToBuild: true,
  index: 0, flags: F.IS_STACKABLE, height: 15, price: 60,
};
const base = { ...shrub, index: 1, name: "Plinth", identifier: "custom.plinth",
  flags: F.IS_STACKABLE | F.FULL_TILE | F.SUPPORTS_ABOVE, height: 8, price: 100 };
const zone = { targetType: "zone", targetId: 1, style: "trees", density: "lush" } as const;
function fixture(changes: Partial<TileSummary> = {}) {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "Corner", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 1, trafficScore: 0 }];
  for (let x = 8; x <= 24; x++) for (let y = 8; y <= 24; y++) {
    grid.applyTiles([{ ...grid.get(x, y)!, owned: false }]);
  }
  const tile = { ...grid.get(16, 16)!, owned: true, ...changes };
  grid.applyTiles([tile]);
  return { grid, world, tile };
}

test("quadrant bits, diagonal, half and three-quarter shapes rotate like the engine", () => {
  const turns = [0, 1, 2, 3];
  assert.deepEqual(turns.map(q => sceneryShape(0, 0, q).mask), [4, 8, 1, 2]);
  const masks = (flags: number) => turns.map(d => sceneryShape(flags | F.FULL_TILE, d, 3).mask);
  assert.deepEqual(masks(F.HALF_TILE), [12, 9, 3, 6]);
  assert.deepEqual(masks(F.DIAGONAL), [10, 5, 10, 5]);
  assert.deepEqual(masks(F.DIAGONAL | F.THREE_QUARTERS), [14, 13, 11, 7]);
  const { tile } = fixture();
  const half = { ...shrub, flags: F.FULL_TILE | F.HALF_TILE };
  const blocked: TileSpan = { kind: "small_scenery", baseZ: 112, clearanceZ: 128, mask: 12 };
  const poses = [...sceneryPoses(tile, half, { z: 0 }, 0, [blocked])];
  assert.deepEqual(poses.map(p => p.direction), [2]);
  assert.equal(poses[0]?.volume.mask, 3);
  assert.equal(overlap(blocked, { ...blocked, baseZ: 128, clearanceZ: 144 }), false);
});

test("slope heights are sampled at each corner, with native full-tile centre and double slope", () => {
  const t = { surfaceZ: 112, slope: 3 };
  assert.deepEqual([0, 1, 2, 3].map(q => sceneryGround(t, false, q)), [116, 116, 124, 124]);
  assert.equal(sceneryGround(t, true, 0), 120);
  assert.equal(sceneryGround({ ...t, slope: 27 }, false, 2), 136);
  assert.equal(sceneryGround({ ...t, slope: 5 }, false, 0), 120);
});

test("density counts occupied quarters, rejects overlap and respects exact dry-run cache keys", async () => {
  const spans: TileSpan[] = [{ kind: "small_scenery", baseZ: 112, clearanceZ: 128, mask: 1, object: 0 }];
  const { grid, world, tile } = fixture({ hasScenery: true, spans });
  const wire = encodeMapTiles({ mapWidth: 32, mapHeight: 32, x0: 16, y0: 16, width: 1, height: 1 }, [tile]);
  assert.deepEqual(decodeMapTiles(wire)[0]!.spans, spans);
  const plan = await validateDecorations({
    async queryBatch(calls) {
      return { results: calls.map(c => ({ ok: c.args.quadrant !== 3, cost: 60, error: c.args.quadrant === 3 ? 1 : 0 })) };
    },
  }, 500, accept => planDecorateArea(grid, [shrub], [], world, { ...zone, accept }));
  assert.deepEqual(plan.steps.map(s => s.call.args.quadrant).sort(), [0, 1]);
  assert.equal(planDecorateArea(grid, [shrub], [], world, { ...zone, density: "medium" }).steps.length, 1);
  assert.equal(planDecorateArea(grid, [shrub], [], world, { ...zone, density: "light" }).steps.length, 0);
});

test("under-track, raised and water placement respect actual volume and support flags", () => {
  const { grid, world, tile } = fixture({ hasTrack: true, spans: [{ kind: "track", baseZ: 128, clearanceZ: 176 }] });
  const plan = (placement: "above" | "under" | "water", obj = shrub) =>
    planDecorateArea(grid, [obj], [], world, { ...zone, placement });
  assert.equal(plan("under").steps.length, 4);
  assert.equal(plan("under", { ...shrub, height: 17 }).steps.length, 0);
  assert.equal(plan("above").steps.length, 0);
  assert.equal(plan("above", { ...shrub, flags: F.IS_STACKABLE | F.NO_SUPPORTS }).steps[0]?.call.args.z, 176);
  grid.applyTiles([{ ...tile, hasTrack: false, waterHeight: 144, spans: [] }]);
  assert.equal(plan("water", { ...shrub, flags: 0 }).steps.length, 0);
  assert.equal(plan("water").steps[0]?.z, 144);
  grid.applyTiles([{ ...tile, hasTrack: false, hasScenery: true, spans: [
    { kind: "small_scenery", baseZ: 112, clearanceZ: 120, object: 1, mask: 15 },
  ] }]);
  const above = planDecorateArea(grid, [base, shrub], [], world, { ...zone, placement: "above" });
  assert.equal(above.steps.length, 4);
  assert.ok(above.steps.every(s => s.call.args.z === 120));
});

test("stack budgets include the base and never buy an incomplete pair", async () => {
  const { grid, world } = fixture();
  const plan = (budget: number) => validateDecorations({
    async queryBatch(calls) {
      return { results: calls.map(c => ({ ok: true, cost: c.args.object === 1 ? 100 : 60, error: 0 })) };
    },
  }, budget, accept => planDecorateArea(grid, [base, shrub], [], world, { ...zone, placement: "stacked", accept }));
  assert.equal((await plan(159)).steps.length, 0);
  assert.deepEqual((await plan(160)).steps.map(s => s.call.args.z), [0, 120]);
});

test("live stacked landscaping fills four raised corners and removes them without disturbing the base", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-scenery-space", ipcPort: 19776, hostPort: 11776 }, async ({ session }) => {
    const { engine, world } = session;
    const view = await engine.refreshWorld();
    const opts = { targetType: "entrance", style: "trees", density: "lush", world: view } as const;
    const cheap = await engine.decorateArea({ ...opts, placement: "stacked", budgetCapTenths: 1 });
    assert.equal(cheap.ok, false);
    const stacked = await engine.decorateArea({ ...opts, placement: "stacked" });
    assert.ok(stacked.ok, stacked.message);
    const gather = async () => {
      const grid = await world.getGrid();
      const tiles = [];
      for (let x = 0; x < grid.width; x++) for (let y = 0; y < grid.height; y++) {
        const t = grid.get(x, y);
        if (t?.decorations?.length) tiles.push(t);
      }
      return tiles;
    };
    const initial = await gather();
    assert.ok(initial.length > 0 && initial.every(t => t.decorations!.length === 2));
    const fill = await engine.decorateArea({ ...opts, placement: "above" });
    assert.ok(fill.ok, fill.message);
    const full = (await gather()).find(t => t.decorations!.length === 5);
    assert.ok(full);
    const top = full.spans!.filter(s => s.baseZ === full.spans![0]!.clearanceZ);
    assert.deepEqual(top.map(s => s.mask).sort(), [1, 2, 4, 8]);
    const denied = await engine.decorateArea({ ...opts, mode: "remove", style: "structures" });
    assert.equal(denied.ok, false);
    for (let i = 0; i < 3; i++) await engine.decorateArea({ ...opts, mode: "remove" });
    const bases = await gather();
    assert.equal(bases.length, initial.length);
    assert.ok(bases.every(t => t.decorations!.length === 1 && t.decorations![0]!.z === t.surfaceZ));
    await engine.decorateArea({ ...opts, mode: "remove", style: "structures" });
    assert.equal((await gather()).length, 0);
  });
});
