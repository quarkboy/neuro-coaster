import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  ClearableItemFlag,
  MapSelectType,
  OBJECT_ENTRY_INDEX_NULL,
  SmallSceneryFlag,
  manhattan,
  tileToWorld,
  worldToTile,
  type LoadedObjectSummary,
  type TileSummary,
} from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import {
  listAvailableSceneryStyles,
  planDecorateArea,
} from "../packages/orchestrator/src/solver/scenery.ts";
import { planTerraformZone } from "../packages/orchestrator/src/solver/terraform.ts";
import {
  classifyPathAdditions,
  planFurnishArea,
} from "../packages/orchestrator/src/solver/upkeep.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeStubWorld } from "./helpers/stub-engine.ts";

function makeGrid(width = 32, height = 32): TileGrid {
  const tiles: TileSummary[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      tiles.push({
        x,
        y,
        surfaceZ: 112,
        slope: 0,
        waterHeight: 0,
        owned: x >= 2 && x < width - 2 && y >= 2 && y < height - 2,
        hasRights: false,
        hasPath: false,
        pathZ: 0,
        pathIsQueue: false,
        pathSlopeDir: null,
        pathEdges: 0,
        hasTrack: false,
        hasScenery: false,
        hasEntrance: false,
      });
    }
  }
  return new TileGrid(width, height, tiles);
}

const SAMPLE_ADDITIONS: LoadedObjectSummary[] = [
  { type: "footpath_addition", index: 0, identifier: "rct2.footpath_item.bench1", name: "Wood Bench" },
  { type: "footpath_addition", index: 1, identifier: "rct2.footpath_item.litter1", name: "Litter Bin" },
  { type: "footpath_addition", index: 2, identifier: "rct2.footpath_item.lamp1", name: "Park Lamp" },
  { type: "footpath_addition", index: 3, identifier: "rct2.footpath_item.qtv1", name: "Queue TV" },
];

const SAMPLE_SCENERY: LoadedObjectSummary[] = [
  { type: "small_scenery", index: 0, identifier: "rct2.scenery_small.tcf", name: "Fir Tree", flags: 0, price: 150 },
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
  const grid = makeGrid();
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
  assert.ok(benchesAndBins.calls.length >= 4);
  for (let i = 0; i < benchesAndBins.tiles.length; i++) {
    for (let j = i + 1; j < benchesAndBins.tiles.length; j++) {
      assert.ok(manhattan(benchesAndBins.tiles[i]!, benchesAndBins.tiles[j]!) >= 2);
    }
  }
  // Ensure bench (object 0) is never placed on sloped tile (12, 10)
  for (const call of benchesAndBins.calls) {
    if (worldToTile(Number(call.args.x)) === 12 && worldToTile(Number(call.args.y)) === 10) {
      assert.notEqual(call.args.object, 0, "Should not place bench on sloped path tile");
    }
  }

  const queueTvs = planFurnishArea(grid, SAMPLE_ADDITIONS, world, {
    targetType: "whole_park",
    item: "queue_tvs",
  });
  assert.ok(queueTvs.calls.length >= 2);
  for (const t of queueTvs.tiles) {
    assert.equal(grid.get(t.x, t.y)?.pathIsQueue, true);
  }

  const repairs = planFurnishArea(grid, SAMPLE_ADDITIONS, world, {
    targetType: "whole_park",
    item: "repair_vandalism",
  });
  assert.equal(repairs.itemCount, 1);
  assert.equal(repairs.calls[0]?.action, "footpathadditionremove");
  assert.equal(repairs.calls[1]?.action, "footpathadditionplace");
  assert.equal(worldToTile(Number(repairs.calls[0]?.args.x)), 10);
});

test("planDecorateArea filters scenery themes, scales by density, and avoids protected tiles", () => {
  const grid = makeGrid();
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
  assert.equal(spookyLight.calls.length, 10);
  for (const c of spookyLight.calls) {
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
  assert.ok(lush.calls.length > spookyLight.calls.length);
});

test("planTerraformZone plans protected clear_trees, flatten, raise_hill, dig_lake, fill_water, and paint_ground", () => {
  const grid = makeGrid();
  grid.applyTiles([
    { ...grid.get(14, 14)!, hasPath: true, pathZ: 112 },
    { ...grid.get(15, 14)!, hasScenery: true },
    { ...grid.get(16, 14)!, surfaceZ: 128 },
    { ...grid.get(17, 14)!, waterHeight: 128, surfaceZ: 96 },
  ]);

  const world = makeStubWorld();
  world.analysis.zones = [
    { id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 },
  ];

  const cleared = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "clear_trees" });
  assert.equal(cleared.calls.length, 1);
  assert.equal(cleared.calls[0]?.action, "clearscenery");
  assert.equal(cleared.calls[0]?.args.itemsToClear, ClearableItemFlag.SMALL_SCENERY);

  const flat = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "flatten_for_building" });
  assert.equal(flat.calls.length, 1);
  assert.equal(flat.calls[0]?.action, "landlower");
  assert.equal(flat.calls[0]?.args.selectionType, MapSelectType.FULL);

  const hill = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "raise_hill" });
  assert.equal(hill.calls.length, 2);
  assert.equal(hill.calls[0]?.action, "landraise");

  const lake = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "dig_lake" });
  assert.equal(lake.calls.length, 2);
  assert.equal(lake.calls[0]?.action, "landlower");
  assert.equal(lake.followUpCalls[0]?.action, "waterraise");

  const filled = planTerraformZone(grid, SAMPLE_SURFACES, world, { zoneId: 1, operation: "fill_water" });
  assert.equal(filled.calls.length, 1);
  assert.equal(filled.calls[0]?.action, "waterlower");

  const painted = planTerraformZone(grid, SAMPLE_SURFACES, world, {
    zoneId: 1,
    operation: "paint_ground",
    groundStyle: "sand",
  });
  assert.equal(painted.calls.length, 1);
  assert.equal(painted.calls[0]?.action, "surfacesetstyle");
  assert.equal(painted.calls[0]?.args.surfaceStyle, 1);
  assert.equal(painted.calls[0]?.args.edgeStyle, OBJECT_ENTRY_INDEX_NULL);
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
  const config = loadConfig();
  const srv = await MockNeuroServer.start();
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: `ws://127.0.0.1:${srv.port}`,
    ipcRequestTimeoutMs: 15_000,
    launch: {
      userDataPath: path.join(config.rootDir, "run/test-landscaping-user"),
      ipcPort: 19862,
      hostPort: 11903,
    },
  });

  try {
    await session.connect();
    await session.startDirector();
    await srv.waitForFrame((f) => f.command === "actions/register");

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
            if (t && t.owned && t.hasScenery && !t.hasPath && !t.hasTrack && !t.hasEntrance) return true;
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
  } finally {
    await session.close();
    await srv.close();
  }
});
