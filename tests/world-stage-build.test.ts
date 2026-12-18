import assert from "node:assert/strict";
import test from "node:test";
import {
  boundsOfTiles,
  decodeMapTiles,
  dirDelta,
  encodeMapTiles,
  rectsTouch,
  reverseDir,
  tileToWorld,
  PROTOCOL_VERSION,
  worldToTile,
  type EngineActionCall,
  type EngineActionResult,
  type GetMapTilesParams,
  type IpcEvent,
  type MapTilesWire,
  type TileSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { LiveDirectorEngine } from "../packages/orchestrator/src/director/live-engine.ts";
import { formatInspectReport, formatParkBrief } from "../packages/orchestrator/src/director/presenter.ts";
import { makeStubWorld, StubDirectorEngine } from "./helpers/stub-engine.ts";
import { makeGrid } from "./helpers/offline-world.ts";
import { executeBuildPlan } from "../packages/orchestrator/src/director/build-executor.ts";
import { optionalStep, type BuildPlan, type BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";
import { HeadlessStage, type StagedBuild } from "../packages/orchestrator/src/stage/stage.ts";
import { ViewportStage } from "../packages/orchestrator/src/stage/viewport-stage.ts";
import { WorldModel } from "../packages/orchestrator/src/world/world-model.ts";

function blankTile(x: number, y: number): TileSummary {
  return {
    x,
    y,
    surfaceZ: 112,
    slope: 0,
    waterHeight: 0,
    owned: true,
    hasRights: false,
    hasPath: false,
    pathZ: 0,
    pathIsQueue: false,
    pathSlopeDir: null,
    pathEdges: 0,
    hasTrack: false,
    hasScenery: false,
    hasEntrance: false,
  };
}

/** Stands in for the plugin's map: serves `get_map_tiles` from an in-memory tile array. */
class FakeMap {
  readonly tiles: TileSummary[] = [];
  readonly requests: GetMapTilesParams[] = [];
  private listeners = new Set<(evt: IpcEvent) => void>();
  readonly width: number;
  readonly height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) this.tiles.push(blankTile(x, y));
    }
  }

  at(x: number, y: number): TileSummary {
    return this.tiles[y * this.width + x];
  }

  /** Changes a tile the way a `GameAction` would, optionally announcing it like the plugin does. */
  edit(x: number, y: number, patch: Partial<TileSummary>, announce = true): void {
    Object.assign(this.at(x, y), patch);
    if (announce) {
      this.emit({ v: PROTOCOL_VERSION, type: "evt", event: "map_dirty", payload: { full: false, rects: [{ x0: x, y0: y, x1: x, y1: y }] } });
    }
  }

  emit(evt: IpcEvent): void {
    for (const l of this.listeners) l(evt);
  }

  readonly client = {
    onEvent: (listener: (evt: IpcEvent) => void) => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    },
    getMapTiles: async (params: GetMapTilesParams = {}): Promise<MapTilesWire> => {
      this.requests.push(params);
      const x0 = params.x0 ?? 0;
      const y0 = params.y0 ?? 0;
      const width = Math.min(params.width ?? this.width, this.width - x0);
      const height = Math.min(params.height ?? this.height, this.height - y0);
      const rect: TileSummary[] = [];
      for (let y = y0; y < y0 + height; y++) {
        for (let x = x0; x < x0 + width; x++) rect.push(structuredClone(this.at(x, y)));
      }
      return encodeMapTiles({ mapWidth: this.width, mapHeight: this.height, x0, y0, width, height }, rect);
    },
  } as unknown as IpcClient;
}

test("coords helpers agree with OpenRCT2 conventions", () => {
  assert.equal(tileToWorld(3), 96);
  assert.equal(worldToTile(95), 2);
  assert.equal(worldToTile(96), 3);
  assert.deepEqual(dirDelta(0), { dx: -1, dy: 0, dir: 0 });
  assert.deepEqual(dirDelta(1), { dx: 0, dy: 1, dir: 1 });
  assert.equal(reverseDir(1), 3);
  assert.deepEqual(boundsOfTiles([{ x: 4, y: 9 }, { x: 6, y: 7 }], 1), { x0: 3, y0: 6, x1: 7, y1: 10 });
  assert.equal(boundsOfTiles([]), null);
  assert.equal(rectsTouch({ x0: 0, y0: 0, x1: 2, y1: 2 }, { x0: 2, y0: 2, x1: 5, y1: 5 }), true);
  assert.equal(rectsTouch({ x0: 0, y0: 0, x1: 2, y1: 2 }, { x0: 3, y0: 0, x1: 5, y1: 5 }), true, "adjacent counts");
  assert.equal(rectsTouch({ x0: 0, y0: 0, x1: 2, y1: 2 }, { x0: 4, y0: 0, x1: 5, y1: 5 }), false);
});

test("columnar map codec round-trips every tile field and is far smaller than per-tile objects", () => {
  const tiles: TileSummary[] = [];
  for (let y = 10; y < 14; y++) {
    for (let x = 20; x < 25; x++) tiles.push(blankTile(x, y));
  }
  Object.assign(tiles[0], { surfaceZ: 96, slope: 5, waterHeight: 128, owned: false, hasRights: true });
  Object.assign(tiles[3], {
    hasPath: true,
    pathZ: 112,
    pathIsQueue: true,
    pathSlopeDir: 0,
    pathEdges: 0b1010,
    wallEdges: 0b0101,
    spans: [{ kind: "path", baseZ: 112, clearanceZ: 144 }],
  });
  Object.assign(tiles[7], {
    hasTrack: true,
    hasScenery: true,
    spans: [
      { kind: "track", baseZ: 160, clearanceZ: 192 },
      { kind: "small_scenery", baseZ: 112, clearanceZ: 128 },
    ],
  });
  Object.assign(tiles[19], { hasEntrance: true, isParkEntrance: true, pathSlopeDir: 3, hasPath: true, pathZ: 96 });

  const header = { mapWidth: 100, mapHeight: 100, x0: 20, y0: 10, width: 5, height: 4 };
  const wire = encodeMapTiles(header, tiles);
  assert.deepEqual(decodeMapTiles(JSON.parse(JSON.stringify(wire))), tiles);

  const full: TileSummary[] = [];
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) full.push(blankTile(x, y));
  }
  const columnar = JSON.stringify(encodeMapTiles({ mapWidth: 100, mapHeight: 100, x0: 0, y0: 0, width: 100, height: 100 }, full));
  const perTile = JSON.stringify(full);
  assert.equal(columnar.length * 8 < perTile.length, true, `${columnar.length} vs ${perTile.length} bytes`);
});

test("WorldModel loads in row bands, then re-reads only dirty rectangles and tracks what changed", async () => {
  const map = new FakeMap(40, 40);
  const world = new WorldModel(map.client, { bandRows: 16 });
  world.attach();

  const grid = await world.getGrid();
  assert.deepEqual(
    map.requests.map((r) => [r.y0, r.height]),
    [[0, 16], [16, 16], [32, 16]],
    "full load is split into row bands",
  );
  const loaded = world.getRevision();

  // Nothing dirty: no IPC at all.
  map.requests.length = 0;
  assert.equal(await world.getGrid(), grid);
  assert.equal(map.requests.length, 0);

  // Another player builds a path; the plugin reports it; only that rectangle is re-read.
  map.edit(10, 12, { hasPath: true, pathZ: 112 });
  assert.equal(grid.get(10, 12)?.hasPath, false, "not yet refreshed");
  // Reported but not yet re-read: a plan over that area already counts as stale.
  assert.equal(world.changedSince(loaded, { x0: 9, y0: 11, x1: 12, y1: 13 }), true);
  assert.equal(world.changedSince(loaded, { x0: 20, y0: 20, x1: 25, y1: 25 }), false);
  const same = await world.getGrid();
  assert.equal(same, grid, "the grid object is updated in place");
  assert.equal(grid.get(10, 12)?.hasPath, true);
  assert.deepEqual(map.requests, [{ x0: 10, y0: 12, width: 1, height: 1 }]);

  // A plan made at `loaded` over that area is stale; one elsewhere is not.
  assert.equal(world.changedSince(loaded, { x0: 9, y0: 11, x1: 12, y1: 13 }), true);
  assert.equal(world.changedSince(loaded, { x0: 20, y0: 20, x1: 25, y1: 25 }), false);
  assert.equal(world.changedSince(world.getRevision(), { x0: 9, y0: 11, x1: 12, y1: 13 }), false);

  // An unbounded change (e.g. a ride demolished) reloads everything and invalidates every plan.
  map.requests.length = 0;
  const beforeFull = world.getRevision();
  map.edit(30, 30, { hasTrack: true }, false);
  map.emit({ v: PROTOCOL_VERSION, type: "evt", event: "map_dirty", payload: { full: true, rects: [] } });
  const reloaded = await world.getGrid();
  assert.equal(reloaded.get(30, 30)?.hasTrack, true);
  assert.equal(map.requests.length, 3);
  assert.equal(world.changedSince(beforeFull, { x0: 0, y0: 0, x1: 1, y1: 1 }), true);

  // Dirty area covering most of the map falls back to a full reload instead of many reads.
  map.requests.length = 0;
  map.emit({ v: PROTOCOL_VERSION, type: "evt", event: "map_dirty", payload: { full: false, rects: [{ x0: 0, y0: 0, x1: 39, y1: 30 }] } });
  await world.getGrid();
  assert.equal(map.requests.every((r) => r.x0 === 0 && r.height === 16), true);

  world.dispose();
  map.requests.length = 0;
  map.edit(1, 1, { hasPath: true });
  await world.getGrid();
  assert.equal(map.requests.length, 0, "a disposed model no longer listens");
});

/** Records every batch and answers from a script, like a very small game engine. */
class FakeEngineClient {
  queries: EngineActionCall[][] = [];
  executed: EngineActionCall[] = [];
  highlights: TileXY[][] = [];
  /** Returns false to make an action fail. */
  allowQuery: (call: EngineActionCall) => boolean = () => true;
  allowExecute: (call: EngineActionCall) => boolean = () => true;

  private result(call: EngineActionCall, ok: boolean): EngineActionResult {
    if (!ok) return { ok: false, error: 1, errorMessage: `blocked ${call.action}`, cost: 0 };
    return { ok: true, error: 0, cost: 100, ...(call.action === "ridecreate" ? { data: { ride: 7 } } : {}) };
  }

  readonly client = {
    queryBatch: async (calls: EngineActionCall[]) => {
      this.queries.push(calls);
      return { results: calls.map((c) => this.result(c, this.allowQuery(c))) };
    },
    executeBatch: async (calls: EngineActionCall[], stopOnError = true) => {
      const results: EngineActionResult[] = [];
      let completedCount = 0;
      for (const call of calls) {
        const ok = this.allowExecute(call);
        this.executed.push(call);
        results.push(this.result(call, ok));
        if (ok) completedCount++;
        else if (stopOnError) break;
      }
      return { results, completedCount };
    },
    setHighlight: async (tiles: TileXY[]) => {
      this.highlights.push(tiles);
      return { applied: true };
    },
    focusCamera: async () => ({ applied: true }),
  } as unknown as IpcClient;
}

function samplePlan(): BuildPlan {
  const path = (x: number, queue: boolean): BuildStep => ({
    kind: queue ? "queue" : "path",
    tile: { x, y: 5 },
    z: 112,
    call: { action: "footpathplace", args: { x: tileToWorld(x), y: tileToWorld(5), z: 112 } },
    usesRide: false,
  });
  return {
    kind: "flat_ride",
    label: "Test Ride",
    site: { x: 5, y: 5 },
    rotation: 0,
    baseZ: 112,
    footprint: [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 7, y: 5 }],
    ride: { rideType: 33, rideObject: 0 },
    steps: [
      { kind: "track", tile: { x: 5, y: 5 }, z: 112, call: { action: "trackplace", args: { x: 160, y: 160, z: 112 } }, usesRide: true },
      { kind: "entrance", tile: { x: 4, y: 5 }, z: 112, call: { action: "rideentranceexitplace", args: { isExit: false } }, usesRide: true },
      path(6, false),
      path(7, true),
      { kind: "configure", call: { action: "ridesetprice", args: { price: 10 } }, usesRide: true },
      { kind: "open", call: { action: "ridesetstatus", args: { status: 1 } }, usesRide: true },
    ],
    queueTiles: 1,
    exitTiles: 1,
  };
}

test("executeBuildPlan dry-runs first, binds the created ride, and rolls back whatever it placed", async () => {
  const stage = new HeadlessStage();

  // Success: ride created, placements queried, every step run against ride #7.
  {
    const game = new FakeEngineClient();
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.ok, true);
    assert.equal(res.rideId, 7);
    assert.equal(res.cost, 700, "ride creation plus six steps");
    assert.deepEqual(game.queries[0].map((c) => c.action), ["trackplace", "footpathplace", "footpathplace"]);
    assert.deepEqual(
      game.executed.map((c) => c.action),
      ["ridecreate", "trackplace", "rideentranceexitplace", "footpathplace", "footpathplace", "ridesetprice", "ridesetstatus"],
    );
    assert.equal(game.executed.filter((c) => "ride" in c.args).every((c) => c.args.ride === 7), true);
  }

  // Stale: the engine rejects a placement up front; nothing is placed and the ride is discarded.
  {
    const game = new FakeEngineClient();
    game.allowQuery = (c) => c.action !== "footpathplace";
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.ok, false);
    assert.equal(res.failure, "stale");
    assert.deepEqual(game.executed.map((c) => c.action), ["ridecreate", "ridedemolish"]);
  }

  // Unaffordable: refused before anything is placed.
  {
    const game = new FakeEngineClient();
    const res = await executeBuildPlan(game.client, samplePlan(), stage, { availableCash: 300 });
    assert.equal(res.failure, "cash");
    assert.equal(String(res.error).includes("Not enough cash"), true);
    assert.deepEqual(game.executed.map((c) => c.action), ["ridecreate", "ridedemolish"]);
  }

  // Engine failure mid-build: placed footpaths are removed, then the ride.
  {
    const game = new FakeEngineClient();
    let paths = 0;
    game.allowExecute = (c) => !(c.action === "footpathplace" && ++paths === 2);
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.failure, "engine");
    assert.deepEqual(
      game.executed.map((c) => c.action),
      ["ridecreate", "trackplace", "rideentranceexitplace", "footpathplace", "footpathplace", "footpathremove", "ridedemolish"],
    );
    assert.equal(game.executed.at(-2)?.args.x, tileToWorld(6), "only the path that was actually placed is removed");
  }
});

test("executeBuildPlan lets a stage build steps itself and runs only what the stage leaves", async () => {
  class WindowStage extends ViewportStage {
    ended = 0;
    offered: number[] = [];
    done = new Set<number>([0]);
    async beginBuild(): Promise<StagedBuild> {
      return {
        rideId: 9,
        cost: 50,
        done: this.done,
        // The stage places the entrance through the game; everything else it hands back.
        step: async (index) => {
          this.offered.push(index);
          return index === 1 ? { ok: true, error: 0, cost: 30 } : null;
        },
        end: async () => {
          this.ended++;
        },
      };
    }
  }

  {
    const game = new FakeEngineClient();
    const stage = new WindowStage(game.client, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    const created: number[] = [];
    const res = await executeBuildPlan(game.client, samplePlan(), stage, {
      onRideCreated: id => {
        assert.deepEqual(stage.offered, [], "construction is marked before the first step");
        created.push(id);
      },
    });
    assert.deepEqual(created, [9]);
    assert.equal(res.ok, true);
    assert.equal(res.rideId, 9, "the ride the stage created is the one the build reports");
    assert.equal(res.cost, 50 + 30 + 400, "the stage's own spend, its step, and the four steps left to the engine");
    assert.deepEqual(game.queries[0].map((c) => c.action), ["footpathplace", "footpathplace"], "built track is not re-queried");
    assert.deepEqual(stage.offered, [1, 2, 3, 4, 5], "a step that is already built is not offered again");
    assert.deepEqual(
      game.executed.map((c) => c.action),
      ["footpathplace", "footpathplace", "ridesetprice", "ridesetstatus"],
      "no second ride, track or entrance",
    );
    assert.equal(game.executed.filter((c) => "ride" in c.args).every((c) => c.args.ride === 9), true);
    assert.deepEqual(game.highlights, [[{ x: 6, y: 5 }], [{ x: 7, y: 5 }], []], "only engine-run steps are presented");
    assert.equal(stage.ended, 1);
  }

  // A failure after the stage built part of it: the stage's ride is discarded and the stage still tidies up.
  {
    const game = new FakeEngineClient();
    const stage = new WindowStage(game.client, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    game.allowExecute = (c) => c.action !== "ridesetprice";
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.failure, "engine");
    assert.deepEqual(game.executed.slice(-3).map((c) => c.action), ["footpathremove", "footpathremove", "ridedemolish"]);
    assert.equal(game.executed.at(-1)?.args.ride, 9);
    assert.equal(stage.ended, 1);
  }

  // An instant stage is never asked to build through windows.
  {
    const game = new FakeEngineClient();
    const stage = new WindowStage(game.client, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    Object.defineProperty(stage, "instant", { value: true });
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.rideId, 7);
    assert.equal(stage.ended, 0);
  }
});

test("ViewportStage presents each step before it runs and an abort rolls the build back", async () => {
  // Paced: one highlight per spatial step, one engine call per step, highlight cleared at the end.
  {
    const game = new FakeEngineClient();
    const stage = new ViewportStage(game.client, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    assert.equal(stage.instant, false);
    const res = await executeBuildPlan(game.client, samplePlan(), stage);
    assert.equal(res.ok, true);
    assert.deepEqual(game.highlights, [[{ x: 5, y: 5 }], [{ x: 4, y: 5 }], [{ x: 6, y: 5 }], [{ x: 7, y: 5 }], []]);
  }

  // Aborted part-way (shutdown): what was placed is taken back and the outcome says so.
  {
    const game = new FakeEngineClient();
    const stage = new ViewportStage(game.client, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    const abort = new AbortController();
    game.allowExecute = (c) => {
      if (c.action === "footpathplace") abort.abort(new Error("stopping"));
      return true;
    };
    const res = await executeBuildPlan(game.client, samplePlan(), stage, { signal: abort.signal });
    assert.equal(res.ok, false);
    assert.equal(res.failure, "cancelled");
    assert.deepEqual(game.executed.slice(-2).map((c) => c.action), ["footpathremove", "ridedemolish"]);
    assert.deepEqual(game.highlights.at(-1), [], "the highlight never outlives the build");
  }

  // Holds and deliberate focuses gate auto-panning.
  {
    let clock = 0;
    const stage = new HeadlessStage({ manualCooldownMs: 1000, now: () => clock });
    assert.equal(stage.canAutoPan(), true);
    const release = stage.hold("menu");
    assert.equal(stage.canAutoPan(), false);
    release();
    release();
    assert.equal(stage.canAutoPan(), false);
    clock = 1000;
    assert.equal(stage.canAutoPan(), true);
    await stage.focus({ x: 0, y: 0 }, "auto");
    assert.equal(stage.canAutoPan(), true, "auto pans do not start a cooldown");
    await stage.focus({ x: 0, y: 0 });
    assert.equal(stage.canAutoPan(), false);
  }
});

test("construction suppresses only the new ride's maintenance advice until the build ends", async () => {
  const game = new FakeEngineClient();
  const park = makeStubWorld();
  const grid = makeGrid(64, 64);
  const ride = { ...park.rides[0]!, id: 7, name: "New", status: "closed" as const, stations: [] };
  const client = Object.assign(game.client, {
    getSnapshot: async () => park.snapshot,
    getGuestsSummary: async () => park.guests,
    getStaff: async () => park.staff,
    getResearch: async () => park.research,
    getRides: async () => park.rides,
    reserveSite: async () => ({ ok: true }),
    releaseSite: async () => ({ ok: true }),
  });
  const engine = new LiveDirectorEngine({
    client, stage: new HeadlessStage(), tracksDir: "",
    world: { getGrid: async () => grid, changedSince: () => false, actorsSince: () => [] } as unknown as WorldModel,
  });
  const plan = samplePlan();
  const proposal = { ...new StubDirectorEngine().proposals[0]!, payload: { kind: "build_plan", plan, revision: 1 } };
  const menu = { menuId: 1, itemName: plan.label, category: "gentle_ride" as const, proposals: [proposal] };
  let during!: Awaited<ReturnType<typeof engine.refreshWorld>>;
  const other = { ...ride, id: 8, name: "Existing" };
  let mixed!: typeof during;
  const query = client.queryBatch.bind(client);
  client.queryBatch = async (...args) => {
    park.rides = [ride];
    during = await engine.refreshWorld();
    park.rides.push(other);
    mixed = await engine.refreshWorld();
    return query(...args);
  };
  const built = await engine.commitSite(menu, proposal, {});
  assert.ok(built.ok, built.message);
  assert.match(formatInspectReport("operations", mixed), /#8 Existing.*missing entrance/);
  assert.doesNotMatch(formatInspectReport("operations", mixed), /#7 New.*missing entrance/);
  assert.match(formatInspectReport("rides", during), /New.*under construction/);
  assert.match(formatParkBrief(during), /#7 under construction/);
  assert.doesNotMatch(formatInspectReport("operations", during), /repair|reopen|closed|missing/);
  assert.match(formatInspectReport("operations", await engine.refreshWorld()), /#7 New.*missing entrance/);
  game.allowExecute = call => call.action !== "trackplace";
  const failed = await engine.commitSite(menu, proposal, {});
  assert.equal(failed.ok, false);
  assert.equal((await engine.refreshWorld()).constructionRideId, undefined, "rollback releases the ride ID");
});

test("a design setting the ride refuses does not undo the build", async () => {
  for (const instant of [true, false]) {
    const game = new FakeEngineClient();
    game.allowExecute = c => c.action !== "ridesetsetting";
    const plan = samplePlan();
    plan.steps.splice(-2, 0, optionalStep("ridesetsetting", { setting: 8, value: 31 }));
    const result = await executeBuildPlan(game.client, plan, Object.assign(new HeadlessStage(), { instant }));
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(game.executed.slice(-2).map(c => c.action), ["ridesetprice", "ridesetstatus"]);
  }
});

test("a late name collision keeps the generated name and still prices and opens the ride", async () => {
  for (const instant of [true, false]) {
    const game = new FakeEngineClient();
    game.client.getRides = async () => [
      { id: 1, name: "Cobra" }, { id: 7, name: "Generated" },
    ] as Awaited<ReturnType<IpcClient["getRides"]>>;
    game.allowExecute = c => c.action !== "ridesetname";
    const plan = samplePlan();
    plan.steps.splice(-2, 0, { kind: "configure", usesRide: true, optional: true, call: { action: "ridesetname", args: { name: "Cobra" } } });
    const stage = Object.assign(new HeadlessStage(), { instant });
    const result = await executeBuildPlan(game.client, plan, stage);
    assert.equal(result.ok, true);
    assert.equal(result.name, "Generated");
    assert.equal(game.executed.find(c => c.action === "ridesetname")?.args.name, "Cobra 2");
    assert.deepEqual(game.executed.slice(-2).map(c => c.action), ["ridesetprice", "ridesetstatus"]);
  }
});

test("an optional rename failure cannot hide a later failure to open", async () => {
  const game = new FakeEngineClient();
  game.client.getRides = async () => [];
  game.allowExecute = c => c.action !== "ridesetname" && c.action !== "ridesetstatus";
  const plan = samplePlan();
  plan.steps.splice(-2, 0, { kind: "configure", usesRide: true, optional: true, call: { action: "ridesetname", args: { name: "Cobra" } } });
  const result = await executeBuildPlan(game.client, plan, new HeadlessStage());
  assert.equal(result.ok, false);
  assert.equal(result.error, "blocked ridesetstatus");
  assert.equal(game.executed.at(-1)?.action, "ridedemolish");
});
