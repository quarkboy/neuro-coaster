import assert from "node:assert/strict";
import test from "node:test";
import {
  ClearableItemFlag,
  MapSelectType,
  RideType,
  OBJECT_ENTRY_INDEX_NULL,
  SmallSceneryFlag,
  decodeMapTiles,
  encodeMapTiles,
  manhattan,
  worldToTile,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
} from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { SceneRunner, type LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import { validateDecorations } from "../packages/orchestrator/src/director/live/decoration-budget.ts";
import { furnishArea, terraformZone } from "../packages/orchestrator/src/director/live/landscaping.ts";
import type { BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { formatInspectReport } from "../packages/orchestrator/src/director/presenter.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import {
  listAvailableSceneryStyles,
  planDecorateArea,
} from "../packages/orchestrator/src/solver/scenery.ts";
import { sceneryContext, spareBuildSite } from "../packages/orchestrator/src/solver/scenery-context.ts";
import { countZoneBuildableTiles, planTerraformZone } from "../packages/orchestrator/src/solver/terraform.ts";
import {
  classifyPathAdditions,
  planFurnishArea,
} from "../packages/orchestrator/src/solver/upkeep.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { StubDirectorEngine, makeStubWorld } from "./helpers/stub-engine.ts";
import { needsGame } from "./helpers/needs-game.ts";

const SAMPLE_ADDITIONS: LoadedObjectSummary[] = [
  { type: "footpath_addition", index: 0, identifier: "rct2.footpath_item.bench1", name: "Wood Bench" },
  { type: "footpath_addition", index: 1, identifier: "rct2.footpath_item.litter1", name: "Litter Bin" },
  { type: "footpath_addition", index: 2, identifier: "rct2.footpath_item.lamp1", name: "Park Lamp" },
  { type: "footpath_addition", index: 3, identifier: "rct2.footpath_item.qtv1", name: "Queue TV" },
];

const SAMPLE_SCENERY: LoadedObjectSummary[] = [
  { type: "small_scenery", availableToBuild: true, index: 0, identifier: "rct2.scenery_small.tcf", name: "Fir Tree", flags: SmallSceneryFlag.IS_TREE, price: 150 },
  { type: "small_scenery", availableToBuild: true, index: 1, identifier: "rct2.scenery_small.flower1", name: "Rose Bush", flags: SmallSceneryFlag.CAN_WITHER, price: 50 },
  { type: "small_scenery", availableToBuild: true, index: 2, identifier: "rct2.scenery_small.fountn1", name: "Stone Fountain", flags: SmallSceneryFlag.IS_FOUNTAIN, price: 300 },
  { type: "small_scenery", availableToBuild: true, index: 3, identifier: "rct2.scenery_small.spook1", name: "Skeleton Tree", flags: 0, price: 180, sceneryGroups: ["rct2.scenery_group.scgspook"] },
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
      pathZ: x > 12 ? 128 : 112,
      pathAdditionIndex: x === 10 ? 1 : undefined,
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
  assert.equal(repairs.steps.length, 1);
  assert.equal(repairs.steps[0]?.call.action, "footpathadditionplace");
  assert.equal(repairs.steps[0]?.call.args.object, 1);
  assert.equal(worldToTile(Number(repairs.steps[0]?.call.args.x)), 10);
});

test("furniture survives wire round trips on independent decks and repairs use the exact object", () => {
  const grid = makeParkGrid();
  const base = { ...grid.get(8, 8)!, hasPath: true, pathZ: 112, pathEdges: 5 };
  const upper = { pathZ: 176, pathEdges: 10, pathIsQueue: true, pathSlopeDir: null };
  const wire = encodeMapTiles({ mapWidth: 48, mapHeight: 48, x0: 8, y0: 8, width: 1, height: 1 }, [{
    ...base, pathHasAddition: true, pathAdditionIndex: 0, pathAdditionBroken: true,
    upperPaths: [{ ...upper, pathHasAddition: true, pathAdditionIndex: 7, pathAdditionBroken: true }],
  }]);
  grid.applyTiles(decodeMapTiles(wire));
  const objects = [...SAMPLE_ADDITIONS, { ...SAMPLE_ADDITIONS[3]!, index: 7 }];
  const plan = (item: "repair_vandalism" | "queue_tvs" | "bins") =>
    planFurnishArea(grid, objects, makeStubWorld(), { targetType: "whole_park", item });
  assert.deepEqual(plan("repair_vandalism").steps.map(({ call }) => [call.action, call.args.z, call.args.object]), [
    ["footpathadditionplace", 112, 0], ["footpathadditionplace", 176, 7],
  ]);
  grid.applyTiles([{ ...base, upperPaths: decodeMapTiles(wire)[0]!.upperPaths }]);
  assert.deepEqual(plan("bins").steps.map(s => s.call.args.z), [112]);
  assert.equal(plan("queue_tvs").itemCount, 0);
  grid.applyTiles([{ ...base, pathHasAddition: true, pathAdditionBroken: true, upperPaths: [upper] }]);
  assert.equal(plan("repair_vandalism").itemCount, 0);
  assert.deepEqual(plan("queue_tvs").steps.map(s => s.call.args.z), [176]);
});

test("coverage persists across jobs, follows ramps and stops at disconnected paths", () => {
  const grid = makeParkGrid();
  const plan = (item: "benches_and_bins" | "bins" | "lamps") =>
    planFurnishArea(grid, SAMPLE_ADDITIONS, makeStubWorld(), { targetType: "zone", targetId: 1, item });
  // x=23 is outside the zone. The ramp at 24 connects to 25, but 26 has no west edge.
  grid.applyTiles([23, 24, 25, 26].map(x => ({
    ...grid.get(x, 32)!, hasPath: true, pathZ: x < 25 ? 112 : 128, pathSlopeDir: x === 24 ? 2 : null,
    pathEdges: x === 26 ? 4 : 5, pathHasAddition: x === 23, pathAdditionIndex: x === 23 ? 1 : undefined,
  })));
  assert.deepEqual(plan("bins").tiles, [{ x: 26, y: 32 }]);
  assert.deepEqual(plan("benches_and_bins").steps.map(s => s.call.args.object), [0, 1]);
  for (const step of plan("benches_and_bins").steps) {
    const x = worldToTile(Number(step.call.args.x));
    grid.applyTiles([{ ...grid.get(x, 32)!, pathHasAddition: true, pathAdditionIndex: Number(step.call.args.object) }]);
  }
  assert.equal(plan("benches_and_bins").itemCount, 0);
  assert.deepEqual(plan("lamps").tiles, [{ x: 24, y: 32 }]);
});

test("demand directs bins to food and litter, seats to nauseating exits and tired crowds, lights to traffic", () => {
  const grid = makeParkGrid();
  const world = makeStubWorld();
  world.guests.heatCells = [];
  const ride = world.rides[0];
  const station = ride.stations[0];
  ride.nausea = 600;
  station.exit = { x: 32 * 20, y: 32 * 9 };
  world.rides.push({ ...ride, id: 2, type: RideType.DRINK_STALL,
    stations: [{ ...station, x: 32 * 30, y: 32 * 9, hasExit: false, exit: undefined }] });
  grid.applyTiles([10, 20, 30, 40].map(x => ({
    ...grid.get(x, 10)!, hasPath: true, pathZ: 112, pathEdges: 5,
  })));
  function first(item: "benches" | "bins" | "lamps" | "benches_and_bins") {
    return planFurnishArea(grid, SAMPLE_ADDITIONS, world,
      { targetType: "whole_park", item, maxPlacements: 1 }).steps[0].call.args;
  }
  assert.equal(first("benches").x, 20 * 32);
  assert.equal(first("bins").x, 30 * 32);
  assert.equal(first("benches_and_bins").object, 0);
  world.guests.litter = [{ x: 40, y: 10, z: 112 }, { x: 40, y: 10, z: 112 }];
  assert.equal(first("bins").x, 40 * 32);
  assert.equal(first("benches_and_bins").object, 1);
  world.guests.litter.forEach(t => t.vomit = true);
  assert.equal(first("bins").x, 30 * 32);
  assert.equal(first("benches").x, 40 * 32);
  world.guests.litter = [];
  world.guests.heatCells = [{ cellX: 5, cellY: 1, count: 40, needRest: 6 }];
  assert.equal(first("lamps").x, 40 * 32);
  assert.equal(first("benches").x, 40 * 32);
});

test("mixed priorities lead with the requested service and fall back when a type is unavailable", () => {
  const grid = makeParkGrid();
  const world = makeStubWorld();
  grid.applyTiles([8, 16, 24, 32].map(x => ({
    ...grid.get(x, 10)!, hasPath: true, pathZ: 112, pathEdges: 5,
  })));
  const objects = (priority: "comfort" | "cleanliness", catalog = SAMPLE_ADDITIONS) =>
    planFurnishArea(grid, catalog, world, { targetType: "whole_park", item: "benches_and_bins",
      priority, maxPlacements: 3 }).steps.map(s => s.call.args.object);
  assert.deepEqual(objects("comfort"), [0, 0, 1]);
  assert.deepEqual(objects("cleanliness"), [1, 1, 0]);
  assert.deepEqual(objects("comfort", SAMPLE_ADDITIONS.slice(1)), [1, 1, 1]);
});

test("TV priority follows station wait and queue length, including distant decks belonging to a targeted ride", () => {
  const grid = makeParkGrid();
  const world = makeStubWorld();
  const ride = world.rides[0];
  const station = ride.stations[0];
  station.queueMinutes = 1;
  ride.stations.push({ ...station, stationIndex: 2, queueMinutes: 8 });
  world.rides.push({ ...ride, id: 0, stations: [{ ...station, queueMinutes: 12 }] });
  const tiles = [0, 1, 1, 1].map((id, i) => ({
    ...grid.get(10 + i, 10)!, hasPath: true, pathZ: 112, pathEdges: 5,
    upperPaths: [{ pathZ: 176, pathIsQueue: true, pathEdges: 5, pathSlopeDir: null,
      queueRideId: id, queueStation: 0 }],
  }));
  grid.applyTiles(decodeMapTiles(encodeMapTiles(
    { mapWidth: 48, mapHeight: 48, x0: 10, y0: 10, width: 4, height: 1 }, tiles)));
  grid.applyTiles([{ ...grid.get(36, 10)!, hasPath: true, pathZ: 112, pathEdges: 5,
    pathIsQueue: true, queueRideId: 1, queueStation: 2 }]);
  const plan = (targetType: "ride" | "whole_park") => planFurnishArea(grid, SAMPLE_ADDITIONS, world,
    { targetType, targetId: 1, item: "queue_tvs" });
  assert.equal(plan("whole_park").steps[0].call.args.z, 176);
  assert.equal(plan("whole_park").tiles[0].x, 10);
  assert.equal(plan("ride").tiles[0].x, 36);
  assert.ok(plan("ride").tiles.every(t => t.x !== 10));
  ride.stations[1].queueMinutes = 1;
  assert.equal(plan("ride").tiles[0].x, 11);
});

test("furnishing styles match nearby variants, restyle in place and remove only requested layers", () => {
  const grid = makeParkGrid();
  const objects = [...SAMPLE_ADDITIONS,
    { ...SAMPLE_ADDITIONS[0], index: 4, identifier: "rct2.footpath_item.benchlog" },
    { ...SAMPLE_ADDITIONS[0], index: 5, identifier: "rct2.footpath_item.benchspc" },
  ];
  const world = makeStubWorld();
  grid.applyTiles([
    { ...grid.get(10, 10)!, hasPath: true, pathZ: 112, pathHasAddition: true, pathAdditionIndex: 1,
      upperPaths: [{ pathZ: 192, pathIsQueue: false, pathEdges: 5, pathSlopeDir: null,
        pathHasAddition: true, pathAdditionIndex: 4 }] },
    { ...grid.get(14, 10)!, hasPath: true, pathZ: 112, pathEdges: 5 },
  ]);
  const plan = (opts: Partial<Parameters<typeof planFurnishArea>[3]>) =>
    planFurnishArea(grid, objects, world, { targetType: "whole_park", item: "benches", ...opts }).steps.map(s => s.call);
  assert.equal(plan({})[0].args.object, 4);
  assert.equal(plan({ style: "classic" })[0].args.object, 0);
  assert.equal(plan({ style: "playful" })[0].args.object, 5);
  assert.deepEqual(plan({ mode: "restyle", style: "classic" }), [
    { action: "footpathadditionplace", args: { x: 320, y: 320, z: 192, object: 0 } },
  ]);
  assert.deepEqual(plan({ mode: "restyle", style: "rustic" }), []);
  assert.deepEqual(plan({ mode: "restyle", item: "bins", style: "rustic" }), []);
  assert.deepEqual(plan({ mode: "remove" }), [
    { action: "footpathadditionremove", args: { x: 320, y: 320, z: 192 } },
  ]);
  assert.deepEqual(plan({ mode: "remove", item: "repair_vandalism" }), []);
});

test("density changes path spacing and fountains can use an intersection", () => {
  const grid = makeParkGrid();
  grid.applyTiles(Array.from({ length: 25 }, (_, i) => ({
    ...grid.get(i + 4, 10)!, hasPath: true, pathZ: 112, pathEdges: 5,
  })));
  const world = makeStubWorld();
  world.rides = [];
  world.guests.heatCells = [];
  const count = (density: "light" | "medium" | "lush") => planFurnishArea(grid, SAMPLE_ADDITIONS, world,
    { targetType: "whole_park", item: "benches", density }).itemCount;
  assert.deepEqual([count("light"), count("medium"), count("lush")], [4, 7, 9]);
  grid.applyTiles([{ ...grid.get(4, 10)!, pathEdges: 15 }]);
  const objects = ["jumpfnt1", "jumpsnw1"].map((stem, index) =>
    ({ ...SAMPLE_ADDITIONS[0], index, identifier: "rct2.footpath_item." + stem }));
  const plan = planFurnishArea(grid, objects, world, { targetType: "whole_park", item: "fountains", style: "playful" });
  assert.equal(plan.tiles[0].x, 4);
  assert.equal(plan.steps[0].call.args.object, 1);
  assert.equal(classifyPathAdditions([objects[0], { ...objects[1], availableToBuild: false }], "playful").fountain, 0);
  assert.equal(classifyPathAdditions([{ ...objects[0], availableToBuild: false }]).fountain, undefined);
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
    { fountain: 0, lamp: 1, bin: 2, bench: 3, queueTv: 4 },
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
  assert.deepEqual(listAvailableSceneryStyles(scenery.map(o => ({ ...o, availableToBuild: true })), groups), ["auto", "trees", "pirate"]);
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

test("decoration only offers verified objects and never substitutes an unavailable theme", () => {
  const restricted = SAMPLE_SCENERY.map(o => ({ ...o, availableToBuild: o.index === 0 }));
  assert.deepEqual(listAvailableSceneryStyles(restricted, SAMPLE_GROUPS), ["auto", "trees"]);
  assert.deepEqual(listAvailableSceneryStyles([{ ...restricted[0]!, availableToBuild: undefined }], SAMPLE_GROUPS), []);
  assert.ok(!getStableActions({ sceneryStyles: [] }).some(a => a.name === "decorate_area"));
  const plan = planDecorateArea(makeParkGrid(32, 32), restricted, SAMPLE_GROUPS, makeStubWorld(), {
    targetType: "ride", targetId: 1, style: "spooky", density: "light",
  });
  assert.equal(plan.steps.length, 0);
  assert.match(plan.missingReason!, /unavailable/);
});

test("repeated decoration respects existing coverage, protected tiles and the last path exit", () => {
  const grid = makeParkGrid(32, 32);
  const update = (x: number, y: number, changes: Partial<TileSummary>) =>
    grid.applyTiles([{ ...grid.get(x, y)!, ...changes }]);
  update(10, 9, { hasPath: true });
  update(10, 10, { hasTrack: true });
  update(10, 8, { wallEdges: 1 });
  update(11, 10, { spans: [{ kind: "banner", baseZ: 112, clearanceZ: 144 }] });
  update(9, 10, { hasSmallScenery: true });
  update(10, 11, { spans: [{ kind: "wall", baseZ: 112, clearanceZ: 144 }] });
  const plan = (density: "light" | "lush") =>
    planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, makeStubWorld(), {
      targetType: "ride", targetId: 1, style: "trees", density,
    });
  const previous = [{ x: 9, y: 10 }];
  for (const density of ["light", "lush"] as const) {
    assert.ok(plan(density).steps.length > 0);
    for (let i = 0; i < 20; i++) {
      const { tiles } = plan(density);
      if (!tiles.length) break;
      for (const t of tiles) {
        assert.ok(!["10,8", "11,10", "9,10", "10,11"].includes([t.x, t.y].join(",")));
        assert.ok(previous.every(p => manhattan(p, t) >= (density === "light" ? 2 : 1)));
        update(t.x, t.y, { hasScenery: true });
        previous.push(t);
      }
    }
    assert.equal(plan(density).steps.length, 0);
    assert.ok(!grid.get(9, 9)!.hasScenery || !grid.get(11, 9)!.hasScenery);
  }
});

test("entrances keep a single fountain across wire round trips and fill around it", () => {
  const grid = makeParkGrid(32, 32);
  grid.applyTiles([{ ...grid.get(16, 16)!, isParkEntrance: true, hasEntrance: true }]);
  const compose = () => planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, makeStubWorld(), {
    targetType: "entrance", style: "auto", density: "medium",
  });
  const initial = compose();
  assert.equal(initial.layoutUsed, "centerpiece");
  assert.equal(initial.steps[0]!.call.args.object, 2);
  assert.ok(initial.steps.slice(1).every(s => s.call.args.object === 0));
  const focal = initial.tiles[0]!;
  const wire = encodeMapTiles({ mapWidth: 32, mapHeight: 32, width: 1, height: 1, x0: focal.x, y0: focal.y },
    [{ ...grid.get(focal.x, focal.y)!, hasScenery: true, hasSmallScenery: true, smallSceneryIndices: [0, 2] }]);
  const decoded = decodeMapTiles(wire);
  assert.deepEqual(decoded[0]?.smallSceneryIndices, [0, 2]);
  grid.applyTiles(decoded);
  const next = compose();
  assert.ok(next.steps.length > 0 && next.steps.every(s => s.call.args.object === 0));
  assert.ok(next.tiles.slice(0, 3).every(t => manhattan(t, focal) === 1));
});

test("clusters repeat a tall anchor and low planting while borders follow path edges", () => {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [{ id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 }];
  const plants = [12, 24, 40, 64, 80].map((height, index) => ({ ...SAMPLE_SCENERY[0]!, index, height }));
  const compose = (layout?: "clusters" | "border") =>
    planDecorateArea(grid, plants, SAMPLE_GROUPS, world, {
      targetType: "zone", targetId: 1, style: "trees", density: "medium", layout,
    });
  const groups = compose();
  assert.equal(groups.layoutUsed, "clusters");
  assert.deepEqual(groups.tiles, compose("clusters").tiles);
  assert.deepEqual(groups.steps.slice(0, 6).map(s => s.call.args.object), [4, 1, 1, 1, 1, 4]);
  assert.ok(groups.tiles.slice(1, 5).every(t => manhattan(t, groups.tiles[0]!) === 1));
  assert.ok(manhattan(groups.tiles[0]!, groups.tiles[5]!) >= 5);
  assert.equal(compose("border").steps.length, 0);
  grid.applyTiles(Array.from({ length: 19 }, (_, i) => ({ ...grid.get(i + 7, 16)!, hasPath: true })));
  const edge = compose("border");
  assert.ok(edge.steps.length >= 6);
  assert.ok(edge.tiles.every(t => Math.abs(t.y - 16) === 1));
  assert.deepEqual(new Set(edge.steps.map(s => s.call.args.object)), new Set([4]));
});

test("decoration replaces rejected sites and expensive objects before reserving spacing", async () => {
  const grid = makeParkGrid(32, 32);
  const plants = [SAMPLE_SCENERY[0]!, { ...SAMPLE_SCENERY[0]!, index: 4, height: 80 }];
  const propose = (accept?: (call: EngineActionCall) => boolean) =>
    planDecorateArea(grid, plants, SAMPLE_GROUPS, makeStubWorld(), {
      targetType: "ride", targetId: 1, style: "auto", density: "light", accept,
    });
  const first = propose().steps[0]!.call.args;
  const plan = await validateDecorations({
    async queryBatch(calls) {
      return { results: calls.map(({ args }) => {
        const ok = args.x !== first.x || args.y !== first.y;
        return { ok, error: ok ? 0 : 1, cost: args.object === 0 ? 15 : 500 };
      }) };
    },
  }, 45, propose);
  assert.equal(plan.steps.length, 3);
  for (const { call: { args } } of plan.steps) {
    assert.ok(args.x !== first.x || args.y !== first.y);
    assert.equal(args.object, 0);
  }
});

test("decoration and ride reports ignore hidden scenery scores", () => {
  const grid = makeParkGrid(40, 40);
  const world = makeStubWorld();
  const rideTrackTiles = Array.from({ length: 18 }, (_, i) => ({ x: 10 + i, y: 10 }));
  grid.applyTiles(rideTrackTiles.map(p => ({ ...grid.get(p.x, p.y)!, hasTrack: true })));
  grid.applyTiles([{ ...grid.get(25, 12)!, hasPath: true, pathZ: 112 }]);
  world.guests.heatCells = [{ cellX: 3, cellY: 1, count: 50 }];
  const first = (score: number, fixed = false) => {
    Object.assign(world.rides[0]!, { sceneryRating: { x: 10, y: 10, score, bonus: 0, fixed } });
    return planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, world, {
      targetType: "ride", targetId: 1, style: "trees", density: "light", rideTrackTiles,
    }).tiles[0]!;
  };
  assert.deepEqual(first(100), first(235));
  assert.equal(first(235).x, 25);
  assert.doesNotMatch(formatInspectReport("rides", world), /scenery bonus|47\/47/);
  assert.equal(first(40, true).x, 25);
});

test("waterable gardens need a reachable, height-compatible path and watering patrol", () => {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  const plant = { ...SAMPLE_SCENERY[1]!, flags: SmallSceneryFlag.CAN_WITHER | SmallSceneryFlag.CAN_BE_WATERED };
  const garden = () => planDecorateArea(grid, [plant], [], world, {
    targetType: "ride", targetId: 1, style: "gardens", density: "medium",
  });
  const path = { ...grid.get(13, 10)!, hasPath: true, pathZ: 112 };
  grid.applyTiles([path]);
  assert.equal(garden().steps.length, 0);
  const worker = { id: 1, name: "Alex", staffType: "handyman" as const, orders: 1, x: 0, y: 0, patrol: [{ x: 13, y: 10 }] };
  world.staff.push(worker);
  assert.equal(garden().steps.length, 0);
  worker.orders = 7;
  assert.ok(garden().tiles.length > 0);
  assert.ok(garden().tiles.every(t => manhattan(t, path) === 1));
  grid.applyTiles([{ ...path, pathZ: 144 }]);
  assert.equal(garden().steps.length, 0);
  grid.applyTiles([path]);
  worker.patrol = [{ x: 10, y: 9 }];
  assert.equal(garden().steps.length, 0);
});

test("decoration preserves reservations, path extensions and a flat building site", () => {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  const land = [];
  for (let x = 6; x <= 13; x++) {
    grid.applyTiles([{ ...grid.get(x, 10)!, hasPath: true, pathZ: 112, pathEdges: 5 }]);
    for (let y = 11; y < 15; y++) land.push(grid.get(x, y)!);
  }
  const context = sceneryContext(grid, world, new Set(["12,9"]));
  assert.ok(context.keepClear.has("14,10") && context.keepClear.has("15,10"));
  const pad = spareBuildSite(grid, land, context.keepClear);
  assert.equal(pad.size, context.keepClear.size + 16);
  const plan = planDecorateArea(grid, SAMPLE_SCENERY, SAMPLE_GROUPS, world, {
    targetType: "ride", targetId: 1, style: "trees", density: "lush", context,
  });
  assert.ok(plan.tiles.length);
  assert.ok(plan.tiles.every(t => !context.keepClear.has(t.x + "," + t.y)));
  assert.ok(context.inspect(grid.get(9, 11)!).visible > 0);
  grid.applyTiles([{ ...grid.get(9, 11)!, wallEdges: 8 }]);
  assert.equal(sceneryContext(grid, world).inspect(grid.get(9, 11)!).visible, 0);
});

test("live decoration can repaint, replace and remove its own props and refuses stale edits", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-decor-edits", ipcPort: 19877, hostPort: 11947 }, async ({ session }) => {
    const { engine, world, ipc } = session;
    const before = await world.getGrid();
    const original: Array<[number, number, number[]]> = [];
    for (let x = 0; x < before.width; x++) for (let y = 0; y < before.height; y++) {
      const indices = before.get(x, y)?.smallSceneryIndices;
      if (indices) original.push([x, y, [...indices]]);
    }
    const hire = await engine.manageStaff({ action: "hire_handyman" });
    assert.ok(hire.ok, hire.message);
    const base = { targetType: "entrance" as const, density: "light" as const, world: await engine.refreshWorld() };
    const added = await engine.decorateArea({ ...base, style: "gardens", colorTheme: "pastel" });
    assert.ok(added.ok, added.message);
    const findOwned = async () => {
      const grid = await world.getGrid();
      const result = [];
      for (let x = 0; x < grid.width; x++) for (let y = 0; y < grid.height; y++) {
        const d = grid.get(x, y)?.decorations?.[0];
        if (d) result.push({ x, y, d });
      }
      return result;
    };
    const own = await findOwned();
    assert.ok(own.length);
    const { x, y, d } = own[0]!;
    const other = new IpcClient({ host: "127.0.0.1", port: 19877, requestTimeoutMs: 5000 });
    try {
      await other.connect();
      await other.registerAgent({ agentId: "evil", agentName: "Evil" });
      const wire = await other.getMapTiles({ x0: x, y0: y, width: 1, height: 1 });
      assert.equal(decodeMapTiles(wire)[0]?.decorations, undefined);
      const attempt = await other.queryBatch([{ action: "smallsceneryremove", expectedDecoration: d,
        args: { x: x * 32, y: y * 32, z: d.z, quadrant: d.quadrant, object: d.object } }]);
      assert.equal(attempt.results[0]?.ok, false);
    } finally {
      other.close();
    }
    const painted = await engine.decorateArea({ ...base, style: "auto", mode: "recolor", colorTheme: "neon" });
    assert.ok(painted.ok, painted.message);
    assert.notEqual((await findOwned())[0]!.d.primaryColour, d.primaryColour);
    const stale = await ipc.executeBatch([{ action: "smallsceneryremove", expectedDecoration: d,
      args: { x: x * 32, y: y * 32, z: d.z, quadrant: d.quadrant, object: d.object } }], true);
    assert.equal(stale.results[0]?.ok, false);
    const cheap = await engine.decorateArea({ ...base, style: "spooky", mode: "restyle", budgetCapTenths: 1 });
    assert.equal(cheap.ok, false);
    assert.equal((await findOwned()).length, own.length);
    const changed = await engine.decorateArea({ ...base, style: "spooky", mode: "restyle" });
    assert.ok(changed.ok, changed.message);
    assert.ok((await findOwned()).some(t => t.d.object !== d.object));
    const removed = await engine.decorateArea({ ...base, style: "auto", mode: "remove" });
    assert.ok(removed.ok, removed.message);
    assert.equal((await findOwned()).length, 0);
    const after = await world.getGrid();
    for (const [tx, ty, objects] of original) assert.deepEqual(after.get(tx, ty)?.smallSceneryIndices, objects);
  });
});

test("targeted tree clearing skips mixed, unknown, protected and distant scenery", () => {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [
    { id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 },
  ];
  const plant = (x: number) => ({
    ...grid.get(x, 16)!, hasSmallScenery: true, hasScenery: true, smallSceneryIndices: [2],
  });
  grid.applyTiles([
    plant(16), { ...plant(17), smallSceneryIndices: [2, 8] }, { ...plant(18), hasPath: true },
    { ...plant(19), hasTrack: true }, plant(20), { ...plant(15), smallSceneryIndices: [] },
    { ...plant(14), wallEdges: 2 }, { ...plant(13), hasEntrance: true },
  ]);
  const opts = { zoneId: 1, operation: "clear_trees" as const, plantFocus: { x: 16, y: 16 } };
  assert.equal(planTerraformZone(grid, SAMPLE_SURFACES, world, opts).steps.length, 0);
  const plan = planTerraformZone(grid, SAMPLE_SURFACES, world, { ...opts, plants: { features: [], smallScenery: [{ name:"Tree", identifier:"tree", index:2, type:"small_scenery" }] } });
  assert.deepEqual(plan.tiles, [{ x: 16, y: 16 }]);
});

test("focused clearing removes one overlapping large tree and preserves a neighbouring landmark", () => {
  const grid = makeParkGrid(32, 32);
  const world = makeStubWorld();
  world.analysis.zones = [
    { id: 1, name: "West", centerX: 16, centerY: 16, rideIds: [], buildableTiles: 100, trafficScore: 0 },
  ];
  const tree = { type: "large_scenery" as const, x: 12, y: 16, object: 7, owned: false, direction: 0,
    z: 112, primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 };
  const tower = { ...tree, x: 16, object: 8 };
  grid.applyTiles([tree, tower].map(f => ({ ...grid.get(f.x, f.y)!, features: [f], hasScenery: true })));
  const obj = { type: "large_scenery", index: 7, identifier: "rct2ww.scenery_large.ovrgrwnt", name: "Old Overgrown Tree",
    footprint: [0, 32].map(x => ({ x, y: 0, z: 0, zClearance: 255 })) };
  const opts = { zoneId: 1, operation: "clear_trees" as const,
    plants: { smallScenery: [], features: [obj, { ...obj, index: 8, identifier: "example.tower" }] } };
  assert.equal(planTerraformZone(grid, SAMPLE_SURFACES, world, opts).steps.length, 0);
  const plan = planTerraformZone(grid, SAMPLE_SURFACES, world, { ...opts, plantFocus: { x: 16, y: 16 } });
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0]?.call.action, "largesceneryremove");
  assert.deepEqual(plan.steps[0]?.call.expectedFeature, tree);
  const sector = planTerraformZone(grid, SAMPLE_SURFACES, world, { ...opts, operation: "clear_plants" });
  assert.deepEqual(sector.steps.map(s => s.call.expectedFeature?.object), [7]);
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
  assert.equal(countZoneBuildableTiles(grid, world.analysis.zones[0]!).drainableTiles, filled.steps.length);
  assert.equal(countZoneBuildableTiles(sunken, world.analysis.zones[0]!).drainableTiles, 0);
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
    getObjects: async () => ({ objects: SAMPLE_ADDITIONS }),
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
    catalog: {} as never,
    scenes: new SceneRunner(client, stage),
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
    srv.sendAction("f-invalid", "furnish_area", { target_type: "whole_park", item: "benches_and_bins", priority: "all" });
    const invalid = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "f-invalid", idx);
    assert.equal(invalid.data?.success, false);
    srv.sendAction("f-style", "furnish_area", { target_type: "whole_park", item: "benches", mode: "restyle" });
    const missing = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "f-style", idx);
    assert.equal(missing.data?.success, false);
    srv.sendAction("f-ok", "furnish_area", { target_type: "whole_park", item: "benches_and_bins",
      priority: "comfort", style: "rustic", density: "light", budget_cap_dollars: 150 });
    const fOk = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "f-ok", idx);
    assert.equal(fOk.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Furnished"), idx);

    idx = srv.frames.length;
    srv.sendAction("d-no-palette", "decorate_area", { target_type: "entrance", style: "auto", density: "light", mode: "recolor" });
    const noPalette = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "d-no-palette", idx);
    assert.equal(noPalette.data?.success, false);
    srv.sendAction("d-invalid", "decorate_area", { target_type: "entrance", style: "auto", density: "light", layout: "unknown" });
    const rejected = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "d-invalid", idx);
    assert.equal(rejected.data?.success, false);
    srv.sendAction("d-ok", "decorate_area", { target_type: "entrance", style: "auto", density: "light", layout: "clusters" });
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

    idx = srv.frames.length;
    engine.world = { ...engine.world, availableSceneryStyles: ["auto", "trees", "spooky"] };
    await director.refreshWorldSafe();
    const refreshed = await srv.waitForFrame(f => f.command === "actions/register", idx);
    assert.match(JSON.stringify(refreshed.data), /spooky/);
    assert.doesNotMatch(JSON.stringify(refreshed.data), /furnish_area/);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Live headless OpenRCT2 furnish_area, decorate_area, and terraform_zone execute cleanly on Crazy Castle", needsGame(), async () => {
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
        for (const layer of t?.upperPaths ?? []) if (layer.pathHasAddition) additionsBefore++;
        if (t?.hasScenery) sceneryBefore++;
      }
    }

    // Add a single classic bench, change just that bench to a log bench,
    // leaving the park's original log benches alone.
    const before = gridBefore.getPathTiles().flatMap(t => [t, ...(t.upperPaths ?? [])])
      .filter(t => t.pathAdditionIndex !== undefined).length;
    const change = async (id: string, mode: string, style: string, verb: string) => {
      const from = srv.frames.length;
      srv.sendAction(id, "furnish_area", {
        target_type: "whole_park", item: "benches", mode, style, density: "light", budget_cap_dollars: 5,
      });
      const result = await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).startsWith(verb), from, 10000);
      assert.match(String(result.data?.message), /1 tile/);
      await srv.waitForReady(from);
      return (await session.world.getGrid()).getPathTiles().flatMap(t => [t, ...(t.upperPaths ?? [])])
        .filter(t => t.pathAdditionIndex !== undefined);
    };
    const added = await change("add-bench", "add", "classic", "Furnished");
    assert.equal(added.length, before + 1);
    const updated = await change("change-bench", "restyle", "rustic", "Restyled");
    assert.equal(updated.length, added.length);
    assert.notDeepEqual(updated.map(t => t.pathAdditionIndex), added.map(t => t.pathAdditionIndex));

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
    await srv.waitForReady(idx);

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
    await srv.waitForReady(idx);

    const gridMid = await session.world.getGrid();
    let additionsAfter = 0;
    let sceneryAfter = 0;
    for (let y = 0; y < gridMid.height; y++) {
      for (let x = 0; x < gridMid.width; x++) {
        const t = gridMid.get(x, y);
        if (t?.pathHasAddition) additionsAfter++;
        for (const layer of t?.upperPaths ?? []) if (layer.pathHasAddition) additionsAfter++;
        if (t?.hasScenery) sceneryAfter++;
      }
    }
    const layers = gridMid.getPathTiles().flatMap(t => [t, ...(t.upperPaths ?? [])]);
    assert.ok(layers.some(layer => layer.pathHasBin && layer.pathAdditionIndex !== undefined));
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
    await srv.waitForReady(idx);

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
    await srv.waitForReady(idx);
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
  assert.equal(trackHug.layoutUsed, "border");
  assert.ok(trackHug.tiles.some((t) => t.x >= 21), "Scenery must extend along distant track segments");
  assert.ok(trackHug.tiles.every((t) => trackTiles.some((tr) => manhattan(t, tr) === 1)));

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
  };

  const res = await terraformZone(ctx, { zoneId: 1, operation: "clear_trees", world: tWorld });
  assert.equal(res.ok, true);
  assert.equal(countZoneBuildableTiles(tGrid, tWorld.analysis.zones[0]!).clearTiles - before.clearTiles, 3);
  assert.match(res.message, /\(\+3 buildable(, \+3 flat)? tile\(s\)\)/);
});
