import test from "node:test";
import path from "node:path";
import assert from "node:assert/strict";
import { SmallSceneryFlag as F, type LoadedObjectSummary } from "@neuro-coaster/protocol";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { planDecorateArea, sceneryMenu } from "../packages/orchestrator/src/solver/scenery.ts";
import { needsGame } from "./helpers/needs-game.ts";

function fixture() {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "Walk", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 1, trafficScore: 0 }];
  return { grid, world };
}
const opts = { targetType: "zone", targetId: 1, style: "auto", density: "light" } as const;
const prop = (index: number, name: string, stem: string, flags = 0): LoadedObjectSummary => ({
  index, name, type: "small_scenery", identifier: "rct2.scenery_small." + stem,
  availableToBuild: true, height: 16, flags: F.FULL_TILE | F.IS_STACKABLE | flags,
});
const picks = (plan: ReturnType<typeof planDecorateArea>) => plan.steps.map(s => s.call.args.object);

test("theme palettes omit loose parts, exact requests retain research and placement checks", () => {
  const { grid, world } = fixture();
  const roof = prop(2, "Dach", "minroof1");
  const locked = { ...prop(4, "Locked", "locked"), availableToBuild: false };
  const smallScenery = [prop(1, "Barrel", "tbr1"), roof, prop(3, "Block", "wdbase"), locked];
  const sceneryGroups = [{ type: "scenery_group", identifier: "rct2.scenery_group.scgmine", index: 0,
    name: "Mine", items: smallScenery.map(o => o.identifier) }];
  const menu = { smallScenery, sceneryGroups, walls: [], features: [] };
  assert.equal(sceneryMenu(menu, "mine").length, 1);
  assert.equal(sceneryMenu(menu, "structures").length, 2);
  const plan = (extra: Partial<Parameters<typeof planDecorateArea>[4]>) =>
    picks(planDecorateArea(grid, smallScenery, sceneryGroups, world, { ...opts, ...extra }));
  assert.deepEqual([...new Set(plan({ style: "mine" }))], [1]);
  assert.deepEqual(plan({ objectId: roof.identifier, colorTheme: "neon" }), [2]);
  assert.deepEqual(plan({ objectId: roof.identifier, quantity: 2 }), [2, 2]);
  assert.deepEqual(plan({ objectId: roof.identifier, accept: () => false }), []);
  assert.deepEqual(plan({ objectId: locked.identifier }), []);
});

test("groves repeat motifs deterministically and eccentric accents use ornaments", () => {
  const { grid, world } = fixture();
  const trees = ["Fir", "Pine", "Ash", "Oak"].map((name, i) => prop(i, name + " Tree", "tree" + i, F.IS_TREE));
  const objects = [...trees, prop(4, "Roman Statue", "tstd"), prop(5, "Roof", "romroof1")];
  const grove = (creativity: "coordinated" | "playful" | "eccentric") =>
    picks(planDecorateArea(grid, objects, [], world, { ...opts, layout: "grove", creativity }));
  assert.notDeepEqual(grove("coordinated"), grove("playful"));
  const sequence = grove("eccentric");
  assert.deepEqual(sequence, grove("eccentric"));
  assert.deepEqual(sequence.slice(0, 4), [sequence[0], sequence[0], sequence[0], 4]);
  assert.ok(!sequence.includes(5));
  assert.equal(picks(planDecorateArea(grid, objects, [], world, { ...opts, layout: "statue_garden" }))[0], 4);
});

test("lilies stay off dry ground unless deliberately selected, stacks prefer solid plinths", () => {
  const { grid, world } = fixture();
  const lily = prop(1, "Lily", "tly");
  assert.deepEqual(picks(planDecorateArea(grid, [lily], [], world, opts)), []);
  assert.deepEqual(picks(planDecorateArea(grid, [lily], [], world, { ...opts, objectId: lily.identifier })), [1]);
  const objects = [prop(2, "Frame", "suppw3", F.SUPPORTS_ABOVE), prop(3, "Plinth", "romroof2", F.SUPPORTS_ABOVE),
    prop(4, "Statue", "tstd")];
  const plan = planDecorateArea(grid, objects, [], world, { ...opts, style: "statues", placement: "stacked" });
  assert.deepEqual(picks(plan).slice(0, 2), [3, 4]);
});

test("SDK scenery search returns a usable identifier and reports the actual purchase", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-creative", ipcPort: 19868, hostPort: 11868,
    scenarioPath: path.resolve("vendor/rct2/Scenarios/Bumbly Bazaar.SC6") }, async ({ srv }) => {
    const report = async (id: string, action: string, args: Record<string, unknown>, match: string) => {
      const start = srv.frames.length;
      srv.sendAction(id, action, args);
      const frame = await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes(match), start);
      return String(frame.data?.message);
    };
    const menu = await report("browse", "inspect_park", { topic: "scenery", style: "mine", search: "barrel" }, "Unlocked scenery.");
    const object_id = menu.match(/rct2\.scenery_small\.tbr1\b/)?.[0];
    assert.ok(object_id, menu);
    const result = await report("exact", "decorate_area", { target_type: "entrance", style: "auto", object_id,
      quantity: 2, creativity: "eccentric", density: "light", budget_cap_dollars: 8 }, "Decorated");
    assert.match(result, /\$8\b.*2× Barrel at 2 sites/);
  });
});

test("avenues follow path edges and flowerbeds require watering access", () => {
  const { grid, world } = fixture();
  for (let x = 5; x <= 25; x++) grid.applyTiles([{ ...grid.get(x, 16)!, hasPath: true, pathEdges: 5, pathZ: 112 }]);
  const objects = [prop(1, "Fir Tree", "tree1", F.IS_TREE), prop(2, "Flowers", "flower1", F.CAN_WITHER | F.CAN_BE_WATERED)];
  const plan = (layout: "avenue" | "flowerbed", waterable: boolean) =>
    planDecorateArea(grid, objects, [], world, { ...opts, layout, context: {
      keepClear: new Set<string>(), inspect: () => ({ visible: 1, waterable, pathDir: 1 }),
    } });
  assert.deepEqual(picks(plan("flowerbed", false)), []);
  const beds = plan("flowerbed", true);
  assert.ok(beds.tiles.length >= 2);
  assert.ok(picks(beds).every(i => i === 2));
  assert.ok(beds.tiles.every(t => Math.abs(t.y - 16) === 1));
  assert.deepEqual(new Set(plan("avenue", false).tiles.map(t => t.y)), new Set([15, 17]));
});
