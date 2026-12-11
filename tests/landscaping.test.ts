import assert from "node:assert/strict";
import test from "node:test";
import {
  ClearableItemFlag,
  MapSelectType,
  OBJECT_ENTRY_INDEX_NULL,
  SmallSceneryFlag,
  manhattan,
  worldToTile,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { SceneRunner, type LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import { furnishArea, terraformZone } from "../packages/orchestrator/src/director/live/landscaping.ts";
import type { BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import {
  listAvailableSceneryStyles,
  planDecorateArea,
} from "../packages/orchestrator/src/solver/scenery.ts";
import { countZoneBuildableTiles, planTerraformZone } from "../packages/orchestrator/src/solver/terraform.ts";
import {
  classifyPathAdditions,
  planFurnishArea,
} from "../packages/orchestrator/src/solver/upkeep.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { StubDirectorEngine, makeStubWorld } from "./helpers/stub-engine.ts";

const SAMPLE_ADDITIONS: LoadedObjectSummary[] = [
  { type: "footpath_addition", index: 0, identifier: "rct2.footpath_item.bench1", name: "Wood Bench" },
  { type: "footpath_addition", index: 1, identifier: "rct2.footpath_item.litter1", name: "Litter Bin" },
  { type: "footpath_addition", index: 2, identifier: "rct2.footpath_item.lamp1", name: "Park Lamp" },
  { type: "footpath_addition", index: 3, identifier: "rct2.footpath_item.qtv1", name: "Queue TV" },
];

const SAMPLE_SCENERY: LoadedObjectSummary[] = [
  { type: "small_scenery", index: 0, identifier: "rct2.scenery_small.tcf", name: "Fir Tree", flags: SmallSceneryFlag.IS_TREE, price: 150 },
  { type: "small_scenery", index: 1, identifier: "rct2.scenery_small.flower1", name: "Rose Bush", flags: SmallSceneryFlag.CAN_WITHER, price: 50 },
  { type: "small_scenery", index: 2, identifier: "rct2.scenery_small.fountn1", name: "Stone Fountain", flags: SmallSceneryFlag.IS_FOUNTAIN, price: 300 },
  { type: "small_scenery", index: 3, identifier: "rct2.scenery_small.spook1", name: "Skeleton Tree", flags: 0, price: 180, sceneryGroups: ["rct2.scenery_group.scgspook"] },
];

const SAMPLE_GROUPS: LoadedObjectSummary[] = [
  { type: "scenery_group", index: 0, identifier: "rct2.scenery_group.scgspook", name: "Spooky Theming", items: ["rct2.scenery_small.spook1"] },
];

const SAMPLE_SURFACES: LoadedObjectSummary[] = [
  { type: "terrain_surface", index: 0, identifier: "rct2.terrain_surface.grass", name: "Grass" },
  { type: "terrain_surface", index: 1, identifier: "rct2.terrain_surface.sand", name: "Sand" },
  { type: "terrain_surface", index: 2, identifier: "rct2.terrain_surface.rock", name: "Rock" },
];

test("planFurnishArea places spaced benches/bins, queue TVs, and repairs vandalized additions", () => {
  const grid = makeParkGrid(32, 32);
  const patch: TileSummary[] = [];
  for (let x = 6; x <= 18; x++) {
    patch.push({
      ...grid.get(x, 10)!,
      hasPath: true,
      pathZ: 112,
      pathSlopeDir: x === 12 ? 2 : null, // sloped middle tile: no bench allowed
      pathEdges: 0b0101,
      pathHasAddition: x === 10,
      pathAdditionBroken: x === 10,
    });
  }
  for (let y = 11; y <= 14; y++) {
    patch.push({
      ...grid.get(8, y)!,
      hasPath: true,
      pathIsQueue: true,
      pathZ: 112,
      pathEdges: 0b1010,
    });
  }
  grid.applyTiles(patch);

  const world = makeStubWorld();
  const palette = classifyPathAdditions(SAMPLE_ADDITIONS);
  assert.deepEqual(palette, { bench: 0, bin: 1, lamp: 2, queueTv: 3 });

  const benchesAndBins = planFurnishArea(grid, SAMPLE_ADDITIONS, world, {
    targetType: "whole_park",
    item: "benches_and_bins",
  });
  assert.ok(benchesAndBins.steps.length >= 4);
  for (let i = 0; i < benchesAndBins.tiles.length; i++) {
    for (let j = i + 1; j < benchesAndBins.tiles.length; j++) {
      assert.ok(manhattan(benchesAndBins.tiles[i]!, benchesAndBins.tiles[j]!) >= 2);
    }
  }
  // Ensure bench (object 0) is never placed on sloped tile (12, 10)
  for (const { call } of benchesAndBins.steps) {
    if (worldToTile(Number(call.args.x)) === 12 && worldToTile(Number(call.args.y)) === 10) {
      assert.notEqual(call.args.object, 0, "Should not place bench on sloped path tile");
    }
  }

  const queueTvs = planFurnishArea(grid, SAMPLE_ADDITIONS, world, {
    targetType: "whole_park",
    item: "queue_tvs",
  });
  assert.ok(queueTvs.steps.length >= 2);
  for (const t of queueTvs.tiles) {
    assert.equal(grid.get(t.x, t.y)?.pathIsQueue, true);
  }

  const repairs = planFurnishArea(grid, SAMPLE_ADDITIONS, world, {
    targetType: "whole_park",
    item: "repair_vandalism",
  });
  assert.equal(repairs.itemCount, 1);
  assert.equal(repairs.steps[0]?.call.action, "footpathadditionremove");
  assert.equal(repairs.steps[1]?.call.action, "footpathadditionplace");
  assert.equal(worldToTile(Number(repairs.steps[0]?.call.args.x)), 10);
});

test("objects are told apart by identifier, flag and group, and custom ones by whole words only", () => {
  const obj = (type: string, index: number, identifier: string, name: string, extra: Partial<LoadedObjectSummary> = {}) =>
    ({ type, index, identifier, name, ...extra }) as LoadedObjectSummary;

  // Stock items are known by identifier, whatever language their names are in.
  assert.deepEqual(
    classifyPathAdditions([
      obj("footpath_addition", 0, "rct2.footpath_item.jumpfnt1", "Springbrunnen"),
      obj("footpath_addition", 1, "rct2.footpath_item.lamppir", "Lampe"),
      obj("footpath_addition", 2, "rct2.footpath_item.littermn", "Abfalleimer"),
      obj("footpath_addition", 3, "rct2tt.footpath_item.medbench", "Bänke"),
      obj("footpath_addition", 4, "rct2.footpath_item.qtv1", "Bildschirm"),
    ]),
    { lamp: 1, bin: 2, bench: 3, queueTv: 4 },
  );
  // Custom items go by whole words: "Cabinet" is not a bin, "Outvoted Sign" is not a TV.
  assert.deepEqual(
    classifyPathAdditions([
      obj("footpath_addition", 0, "author.footpath_item.cab", "Cabinet"),
      obj("footpath_addition", 1, "author.footpath_item.sign", "Outvoted Sign"),
      obj("footpath_addition", 2, "author.footpath_item.b", "Recycling Bin"),
      obj("footpath_addition", 3, "author.footpath_item.t", "Big TV"),
    ]),
    { bin: 2, queueTv: 3 },
  );

  // Ground: "Sand (Red)" is sand, not rock; plain sand is preferred to a variant listed before it.
  const surfaces = [
    obj("terrain_surface", 0, "rct2.terrain_surface.sand_red", "Sand (Red)"),
    obj("terrain_surface", 1, "rct2.terrain_surface.sand", "Sand"),
    obj("terrain_surface", 2, "author.terrain_surface.x", "Volcanic Rock"),
  ];
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 }];
  const paint = (groundStyle: "sand" | "rock" | "ice") =>
    planTerraformZone(makeParkGrid(32, 32), surfaces, world, { zoneId: 1, operation: "paint_ground", groundStyle });
  assert.equal(paint("sand").steps[0]?.call.args.surfaceStyle, 1);
  assert.equal(paint("rock").steps[0]?.call.args.surfaceStyle, 2);
  assert.equal(paint("ice").steps.length, 0);

  // Scenery: trees by the game's flag, themes by scenery group; a stock "Shipwreck" is not pirate theming by its name.
  const scenery = [
    obj("small_scenery", 0, "rct2.scenery_small.tic", "Baum", { flags: SmallSceneryFlag.IS_TREE }),
    obj("small_scenery", 1, "rct2.scenery_small.wreck", "Shipwreck"),
    obj("small_scenery", 2, "rct2.scenery_small.cannon", "Kanone", { sceneryGroups: ["rct2.scenery_group.scgpirat"] }),
  ];
  const groups = [obj("scenery_group", 0, "rct2.scenery_group.scgpirat", "Piraten")];
  assert.deepEqual(listAvailableSceneryStyles(scenery, groups), ["auto", "trees", "pirate"]);
});

test("planDecorateArea filters scenery themes, scales by density, and avoids protected tiles", () => {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles([
    { ...grid.get(10, 10)!, hasTrack: true, isParkEntrance: true },
    { ...grid.get(11, 10)!, hasPath: true, pathZ: 112 },
    { ...grid.get(12, 10)!, hasScenery: true },
  ]);

  const styles = listAvailableSceneryStyles(SAMPLE_SCENERY, SAMPLE_GROUPS);
  assert.equal(styles.includes("trees"), true);
  assert.equal(styles.includes("gardens"), true);
  assert.equal(styles.includes("fountains"), true);
  assert.equal(styles.includes("spooky"), true);

  const world = makeStubWorld();
  const spookyLight = planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, world, {
    targetType: "ride",
    targetId: 1,
    style: "spooky",
    density: "light",
  });
  assert.equal(spookyLight.styleUsed, "spooky");
  assert.equal(spookyLight.steps.length, 10);
  for (const { call: c } of spookyLight.steps) {
    assert.equal(c.action, "smallsceneryplace");
    assert.equal(c.args.object, 3);
    const tx = worldToTile(Number(c.args.x));
    const ty = worldToTile(Number(c.args.y));
    assert.equal(grid.isClearForBuilding(tx, ty, false), true);
  }

  const lush = planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, world, {
    targetType: "ride",
    targetId: 1,
    style: "auto",
    density: "lush",
  });
  assert.ok(lush.steps.length > spookyLight.steps.length);
});

test("planTerraformZone plans protected clear_trees, flatten, raise_hill, dig_lake, fill_water, and paint_ground", () => {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles([
    { ...grid.get(14, 14)!, hasPath: true, pathZ: 112 },
    { ...grid.get(15, 14)!, hasScenery: true, hasSmallScenery: true },
    { ...grid.get(16, 14)!, surfaceZ: 128 },
    { ...grid.get(17, 14)!, waterHeight: 128, surfaceZ: 96 },
  ]);

  const world = makeStubWorld();
  world.analysis.zones = [
    { id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 },
  ];

  const cleared = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "clear_trees" });
  assert.equal(cleared.steps.length, 1);
  assert.equal(cleared.steps[0]?.call.action, "clearscenery");
  assert.equal(cleared.steps[0]?.call.args.itemsToClear, ClearableItemFlag.SMALL_SCENERY);

  // A tile holding only large scenery has nothing `clear_trees` can remove, so it is not planned or counted.
  const withStatue = makeParkGrid(32, 32);
  withStatue.applyTiles([
    { ...withStatue.get(15, 14)!, hasScenery: true, hasSmallScenery: true },
    { ...withStatue.get(15, 15)!, hasScenery: true },
  ]);
  const clearedOne = planTerraformZone(withStatue, SAMPLE_SURFACES, world, { zoneId: 1, operation: "clear_trees" });
  assert.deepEqual(clearedOne.tiles, [{ x: 15, y: 14 }]);
  assert.match(clearedOne.description, /on 1 tile\(s\)/);

  // Water is water only where it stands above the land: the same test for every operation.
  const sunken = makeParkGrid(32, 32);
  sunken.applyTiles([{ ...sunken.get(15, 14)!, waterHeight: 96 }]);
  assert.equal(planTerraformZone(sunken, SAMPLE_SURFACES, world, { zoneId: 1, operation: "fill_water" }).steps.length, 0);
  assert.ok(
    planTerraformZone(sunken, SAMPLE_SURFACES, world, { zoneId: 1, operation: "raise_hill" }).steps.length > 0,
    "land with a water level beneath it is still dry land",
  );

  const flat = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "flatten_for_building" });
  assert.equal(flat.steps.length, 1);
  assert.equal(flat.steps[0]?.call.action, "landlower");
  assert.equal(flat.steps[0]?.call.args.selectionType, MapSelectType.FULL);

  const hill = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "raise_hill" });
  assert.equal(hill.steps.length, 2);
  assert.equal(hill.steps[0]?.call.action, "landraise");

  const lake = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "dig_lake" });
  assert.equal(lake.steps.length, 2);
  assert.equal(lake.steps[0]?.call.action, "landlower");
  assert.equal(lake.followUpSteps[0]?.call.action, "waterraise");

  const filled = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "fill_water" });
  assert.equal(filled.steps.length, 1);
  assert.equal(filled.steps[0]?.call.action, "waterlower");

  const painted = planTerraformZone(grid, SAMPLE_SURFACES, world, {
    zoneId: 1,
    operation: "paint_ground",
    groundStyle: "sand",
  });
  assert.equal(painted.steps.length, 1);
  assert.equal(painted.steps[0]?.call.action, "surfacesetstyle");
  assert.equal(painted.steps[0]?.call.args.surfaceStyle, 1);
  assert.equal(painted.steps[0]?.call.args.edgeStyle, OBJECT_ENTRY_INDEX_NULL);
});

test("landscaping shows a visible stage every edit it makes, and stops at the budget", async () => {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles(
    Array.from({ length: 13 }, (_, i) => ({
      ...grid.get(6 + i, 10)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 0b0101,
    })),
  );

  const log: string[] = [];
  class WatchedStage extends HeadlessStage {
    override readonly instant = false as true;
    override async presentBuildStep(step: BuildStep): Promise<void> {
      log.push(`show ${step.kind}`);
    }
    async settle(): Promise<void> {
      log.push("settle");
    }
  }
  const stage = new WatchedStage();
  const ITEM_COST = 100;
  const client = {
    getSnapshot: async () => ({ cash: 100_000 }),
    queryBatch: async (calls: EngineActionCall[]) => ({
      results: calls.map(() => ({ ok: true, error: 0, cost: ITEM_COST })),
      completedCount: calls.length,
    }),
    executeBatch: async (calls: EngineActionCall[]) => {
      log.push(...calls.map((c) => `run ${c.action}`));
      return { results: calls.map(() => ({ ok: true, error: 0, cost: ITEM_COST })), completedCount: calls.length };
    },
  } as unknown as IpcClient;
  const ctx: LiveContext = {
    client,
    world: { getGrid: async () => grid } as never,
    stage,
    catalog: { load: async () => ({ footpathAdditions: SAMPLE_ADDITIONS }) } as never,
    scenes: new SceneRunner(client, stage),
    pinnedStaffIds: new Set(),
  };

  // Enough for two items; the plan has more.
  const res = await furnishArea(ctx, {
    targetType: "whole_park",
    item: "benches_and_bins",
    budgetCapTenths: 2 * ITEM_COST,
    world: makeStubWorld(),
  });
  assert.equal(res.ok, true);
  assert.match(res.message, /^Furnished 2 tile\(s\) \(benches_and_bins\) in .+ for \$20\.$/);
  assert.deepEqual(log, [
    "show furnish",
    "run footpathadditionplace",
    "show furnish",
    "run footpathadditionplace",
    "settle",
  ]);

  const tooPoor = await furnishArea(ctx, {
    targetType: "whole_park",
    item: "benches_and_bins",
    budgetCapTenths: ITEM_COST - 1,
    world: makeStubWorld(),
  });
  assert.equal(tooPoor.ok, false);
  assert.match(tooPoor.message, /Budget cap \(\$9\.90\) too low \(needs \$10\)/);
});

test("ParkDirector registers furnish_area, decorate_area, terraform_zone cleanly and enforces target_id", async () => {
  const names = getStableActions().map((a) => a.name);
  assert.equal(names.includes("furnish_area"), true);
  assert.equal(names.includes("decorate_area"), true);
  assert.equal(names.includes("terraform_zone"), true);

  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const startupIdx = srv.frames.length;

    let idx = srv.frames.length;
    srv.sendAction("f-bad", "furnish_area", { target_type: "ride", item: "benches" });
    const bad = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "f-bad", idx);
    assert.equal(bad.data?.success, false);

    idx = srv.frames.length;
    srv.sendAction("f-ok", "furnish_area", { target_type: "whole_park", item: "benches_and_bins", budget_cap_dollars: 150 });
    const fOk = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "f-ok", idx);
    assert.equal(fOk.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Furnished"), idx);

    idx = srv.frames.length;
    srv.sendAction("d-ok", "decorate_area", { target_type: "entrance", style: "auto", density: "light" });
    const dOk = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "d-ok", idx);
    assert.equal(dOk.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Decorated"), idx);

    idx = srv.frames.length;
    srv.sendAction("t-ok", "terraform_zone", { zone_id: 1, operation: "clear_trees" });
    const tOk = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "t-ok", idx);
    assert.equal(tOk.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Terraformed"), idx);

    const churn = srv.frames
      .slice(startupIdx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churn, []);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Live headless OpenRCT2 furnish_area, decorate_area, and terraform_zone execute cleanly on Crazy Castle", async () => {
  const game = {
    userDir: "run/test-landscaping-user",
    ipcPort: 19862,
    hostPort: 11903,
    ipcRequestTimeoutMs: 15_000,
  };
  await withLiveDirector(game, async ({ session, srv }) => {
    const gridBefore = await session.world.getGrid();
    let additionsBefore = 0;
    let sceneryBefore = 0;
    for (let y = 0; y < gridBefore.height; y++) {
      for (let x = 0; x < gridBefore.width; x++) {
        const t = gridBefore.get(x, y);
        if (t?.pathHasAddition) additionsBefore++;
        if (t?.hasScenery) sceneryBefore++;
      }
    }

    // 1. furnish_area whole_park with benches_and_bins
    let idx = srv.frames.length;
    srv.sendAction("live-furnish", "furnish_area", {
      target_type: "whole_park",
      item: "benches_and_bins",
      budget_cap_dollars: 500,
    });
    const furCtx = await srv.waitForFrame(
      (f) => f.command === "context" && /Furnished/i.test(String(f.data?.message)),
      idx,
      10_000,
    );
    assert.ok(String(furCtx.data?.message).includes("Furnished"), `Got: ${String(furCtx.data?.message)}`);

    // 2. decorate_area around park entrance
    idx = srv.frames.length;
    srv.sendAction("live-dec", "decorate_area", {
      target_type: "entrance",
      style: "auto",
      density: "light",
      budget_cap_dollars: 500,
    });
    const decCtx = await srv.waitForFrame(
      (f) => f.command === "context" && /Decorated/i.test(String(f.data?.message)),
      idx,
      10_000,
    );
    assert.ok(String(decCtx.data?.message).includes("Decorated"), `Got: ${String(decCtx.data?.message)}`);

    const gridMid = await session.world.getGrid();
    let additionsAfter = 0;
    let sceneryAfter = 0;
    for (let y = 0; y < gridMid.height; y++) {
      for (let x = 0; x < gridMid.width; x++) {
        const t = gridMid.get(x, y);
        if (t?.pathHasAddition) additionsAfter++;
        if (t?.hasScenery) sceneryAfter++;
      }
    }
    assert.ok(additionsAfter > additionsBefore, `Expected additionsAfter (${additionsAfter}) > before (${additionsBefore})`);
    assert.ok(sceneryAfter > sceneryBefore, `Expected sceneryAfter (${sceneryAfter}) > before (${sceneryBefore})`);

    // 3. terraform_zone: find a zone that has scenery tiles and run clear_trees + paint_ground
    const world = await session.director.refreshWorldSafe();
    const sceneryZone =
      world.analysis.zones.find((z) => {
        for (let dy = -8; dy <= 7; dy++) {
          for (let dx = -8; dx <= 7; dx++) {
            const t = gridMid.get(z.centerX + dx, z.centerY + dy);
            if (t && t.owned && t.hasSmallScenery && !t.hasPath && !t.hasTrack && !t.hasEntrance) return true;
          }
        }
        return false;
      }) ?? world.analysis.zones[0]!;

    idx = srv.frames.length;
    srv.sendAction("live-clear", "terraform_zone", {
      zone_id: sceneryZone.id,
      operation: "clear_trees",
    });
    const clrCtx = await srv.waitForFrame(
      (f) => f.command === "context" && /Cleared small scenery/i.test(String(f.data?.message)),
      idx,
      10_000,
    );
    assert.ok(String(clrCtx.data?.message).includes("Cleared small scenery"));

    idx = srv.frames.length;
    srv.sendAction("live-paint", "terraform_zone", {
      zone_id: sceneryZone.id,
      operation: "paint_ground",
      ground_style: "sand",
    });
    const paintCtx = await srv.waitForFrame(
      (f) => f.command === "context" && /Painted ground/i.test(String(f.data?.message)),
      idx,
      10_000,
    );
    assert.ok(String(paintCtx.data?.message).includes("Painted ground"));
  });
});

test("planDecorateArea hugs full coaster track footprints and terraformZone reports unlocked buildable tiles", async () => {
  // 1. Track-hugging scenery around a 16-tile track extending far beyond station circle
  const grid = makeParkGrid(40, 40);
  const trackTiles = Array.from({ length: 16 }, (_, i) => ({ x: 10 + i, y: 20 }));
  grid.applyTiles(trackTiles.map((t) => ({ ...grid.get(t.x, t.y)!, hasTrack: true })));
  const world = makeStubWorld();
  world.rides[0] = {
    ...world.rides[0]!,
    stations: [{ x: 10 * 32, y: 20 * 32, z: 112, hasEntrance: true, hasExit: true }],
  };

  const trackHug = planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, world, {
    targetType: "ride",
    targetId: 1,
    style: "auto",
    density: "lush",
    rideTrackTiles: trackTiles,
  });
  assert.ok(trackHug.tiles.some((t) => t.x >= 21), "Scenery must extend along distant track segments");
  assert.ok(trackHug.tiles.every((t) => trackTiles.some((tr) => manhattan(t, tr) <= 4)));

  // 2. countZoneBuildableTiles & live terraformZone unlocked-tile suffix
  const tGrid = makeParkGrid(32, 32);
  tGrid.applyTiles([
    { ...tGrid.get(15, 14)!, hasScenery: true, hasSmallScenery: true },
    { ...tGrid.get(16, 14)!, hasScenery: true, hasSmallScenery: true },
    { ...tGrid.get(17, 14)!, hasScenery: true, hasSmallScenery: true },
  ]);
  const tWorld = makeStubWorld();
  tWorld.analysis.zones = [{ id: 1, name: "Center", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 }];
  const before = countZoneBuildableTiles(tGrid, tWorld.analysis.zones[0]!);

  const client = {
    getSnapshot: async () => ({ cash: 100_000 }),
    queryBatch: async (calls: EngineActionCall[]) => ({
      results: calls.map(() => ({ ok: true, error: 0, cost: 50 })),
      completedCount: calls.length,
    }),
    executeBatch: async (calls: EngineActionCall[]) => {
      // Simulate the game clearing small scenery on those tiles.
      tGrid.applyTiles(
        calls.map((c) => {
          const tx = worldToTile(Number(c.args.x1));
          const ty = worldToTile(Number(c.args.y1));
          return { ...tGrid.get(tx, ty)!, hasScenery: false, hasSmallScenery: false };
        }),
      );
      return { results: calls.map(() => ({ ok: true, error: 0, cost: 50 })), completedCount: calls.length };
    },
  } as unknown as IpcClient;
  const stage = new HeadlessStage();
  const ctx: LiveContext = {
    client,
    world: { getGrid: async () => tGrid } as never,
    stage,
    catalog: { load: async () => ({ terrainSurfaces: SAMPLE_SURFACES }) } as never,
    scenes: new SceneRunner(client, stage),
    pinnedStaffIds: new Set(),
  };

  const res = await terraformZone(ctx, { zoneId: 1, operation: "clear_trees", world: tWorld });
  assert.equal(res.ok, true);
  assert.equal(countZoneBuildableTiles(tGrid, tWorld.analysis.zones[0]!).clearTiles - before.clearTiles, 3);
  assert.match(res.message, /\(\+3 buildable(, \+3 flat)? tile\(s\)\)/);
});
