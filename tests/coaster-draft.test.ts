import assert from "node:assert/strict";
import test from "node:test";
import {
  RctColour,
  RideMode,
  RideSetSetting,
  TrackElemType,
  dirDelta,
  tileToWorld,
  type CameraFocusParams,
  type CoasterSimResult,
  type EngineActionCall,
  type ExecuteBatchResult,
  type MotorCursorParams,
  type RideTrackPieceInfo,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { CoasterDraftSession, type CoasterBuilderView } from "../packages/orchestrator/src/coaster/session.ts";
import { planCustomCoasterStationSites } from "../packages/orchestrator/src/coaster/station-sites.ts";
import { MotorEngine, type MotorLink } from "../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../packages/orchestrator/src/motor/motor-stage.ts";
import {
  type BuildStep,
} from "../packages/orchestrator/src/solver/build-plan.ts";
import {
  HeadlessStage,
  type BuildStepContext,
  type FocusSource,
  type RideInspectPage,
  type Stage,
} from "../packages/orchestrator/src/stage/stage.ts";
import { FakeGame } from "./helpers/fake-game.ts";
import { makeOfflineSegments, makeOfflineSpec, makeParkGrid } from "./helpers/offline-world.ts";
import { startDraft } from "./helpers/coaster-drafts.ts";

const simOk = (pieceCount: number): CoasterSimResult => ({
  ok: true,
  completedCircuit: true,
  reachedEnd: true,
  stalled: false,
  crashed: false,
  stationOverspeed: false,
  ticksSimulated: 100,
  rideTimeSeconds: 8,
  rideLengthMeters: pieceCount * 4,
  maxSpeedMph: 26,
  averageSpeedMph: 14,
  headSpeedMph: 18,
  maxPositiveVerticalG: 2.1,
  maxNegativeVerticalG: 0.2,
  maxLateralG: 1.0,
  drops: 1,
  highestDropMeters: 6,
  inversions: 0,
  totalAirTimeHundredths: 0,
  ratings: { excitement: 450, intensity: 480, nausea: 250 },
  pieceStats: [],
});

const makeMockIpc = (): { client: IpcClient; executedActions: EngineActionCall[] } => {
  const executedActions: EngineActionCall[] = [];
  const client = {
    getRideTracks: async () => ({
      pieces: executedActions.filter(c => c.action === "trackplace").map(({ args }) => ({
        ...args, rideId: args.ride, type: args.trackType, station: 0,
      })),
    }),
    getRides: async () => {
      const z = executedActions.find(c => c.action === "trackplace")?.args.z;
      if (z === undefined) return [];
      const station: Record<string, unknown> = { stationIndex: 0 };
      for (const { action, args } of executedActions) {
        const kind = args.isExit ? "exit" : "entrance";
        if (action === "rideentranceexitremove") delete station[kind];
        if (action === "rideentranceexitplace") {
          station[kind] = { x: args.x, y: args.y, z, direction: args.direction };
        }
      }
      return [{ id: 77, name: "Test coaster", stations: [station] }];
    },
    coasterCapabilities: async () => ({ available: true, version: 1 }),
    coasterSimulate: async (req: { pieces: unknown[] }) => simOk(req.pieces.length),
    coasterExportTd6: async () => ({ ok: false, error: "disabled" }),
    queryBatch: async (calls: EngineActionCall[]): Promise<ExecuteBatchResult> => ({
      completedCount: calls.length, results: calls.map(() => ({ ok: true, error: 0, cost: 100 })),
    }),
    executeBatch: async (calls: EngineActionCall[]): Promise<ExecuteBatchResult> => {
      executedActions.push(...calls);
      return {
        completedCount: calls.length,
        results: calls.map((c) => ({
          ok: true,
          error: 0,
          cost: 100,
          data: c.action === "ridecreate" ? { ride: 77 } : undefined,
        })),
      };
    },
  } as unknown as IpcClient;
  return { client, executedActions };
};

test("CoasterDraftSession drives Stage choreography when non-instant and MotorStage handles demolish + inspectRide", async () => {
  const segs = makeOfflineSegments();
  const grid = makeParkGrid(48, 48, 112);
  grid.applyTiles(
    Array.from({ length: 12 }, (_, i) => ({
      ...grid.get(12 + i, 13)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 0b0101,
    })),
  );
  const spec = makeOfflineSpec();
  const rideItem = {
    category: "rollercoaster",
    rideType: spec.rideType,
    objectIndex: 0,
    identifier: "rct2.ride.co1",
    legacyIdentifier: "CO1",
    name: "Junior Coaster",
  };
  const sites = planCustomCoasterStationSites(grid, rideItem, spec, segs, { maxSites: 1 });
  assert.ok(sites.length >= 1, "Expected at least one offline station site");
  const site = sites[0]!;

  // 1. Non-instant stage: steps presented individually, performActions + inspectRide + settle called
  {
    const presentedKinds: string[] = [];
    const performed: EngineActionCall[] = [];
    const inspected: Array<{ rideId: number; page?: RideInspectPage }> = [];
    let settled = 0;

    const stage: Stage = {
      instant: false,
      focus: async (_t: CameraFocusParams, _s?: FocusSource) => {},
      setHighlight: async (_tiles: TileXY[]) => {},
      presentBuildStep: async (step: BuildStep, _ctx: BuildStepContext) => {
        presentedKinds.push(step.kind);
      },
      performActions: async (calls: EngineActionCall[]): Promise<ExecuteBatchResult> => {
        performed.push(...calls);
        return { completedCount: calls.length, results: calls.map(() => ({ ok: true, error: 0, cost: 0 })) };
      },
      inspectRide: async (rideId: number, page?: RideInspectPage) => {
        inspected.push({ rideId, page });
      },
      settle: async () => {
        settled++;
      },
      hold: () => () => {},
      canAutoPan: () => true,
      canIdle: () => true,
    };

    const { client, executedActions } = makeMockIpc();
    const started = await startDraft(
      { client, getGrid: async () => grid, stage, segmentsByType: segs, pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false } },
      site,
      { name: "Choreo Coaster", colorTheme: "classic" },
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;

    assert.equal(presentedKinds.filter((k) => k === "track").length, 4, "station pieces presented one by one");
    assert.equal(
      performed.some((a) => a.action === "ridesetappearance" && a.args.value === RctColour.BRIGHT_RED),
      true,
    );

    const view1 = started.view;
    const liftOpt = view1.options.find((o) => o.category === "lift") ?? view1.options[0]!;
    await started.session.addElement(liftOpt.choice);
    await started.session.undoElements(1);
    assert.ok(presentedKinds.includes("demolish"), "undoElements must present demolish step");

    const view2 = started.session.getView();
    const liftOpt2 = view2.options.find((o) => o.category === "lift") ?? view2.options[0]!;
    await started.session.addElement(liftOpt2.choice);

    // Tuning is done in view too, through the stage, not behind its back.
    const directBefore = executedActions.length;
    const tuned = await started.session.tune({ liftSpeedMph: 6 });
    assert.equal(tuned.ok, true, tuned.message);
    assert.ok(performed.some((a) => a.action === "ridesetsetting"));
    assert.equal(executedActions.length, directBefore, "tune must not bypass the stage");

    const fin = await started.session.finish({ name: "Choreo Coaster", openImmediately: true, colorTheme: "neon" });
    assert.equal(fin.ok, true);
    assert.ok(presentedKinds.includes("entrance"));
    assert.ok(presentedKinds.includes("exit"));
    assert.ok(presentedKinds.includes("path") || presentedKinds.includes("queue"));
    assert.ok(performed.some((a) => a.action === "ridesetappearance" && a.args.value === RctColour.BRIGHT_PURPLE));
    assert.deepEqual(inspected, [{ rideId: 77, page: "measurements" }]);
    assert.ok(settled >= 3, "initial configuration, tuning and commissioning settle the UI");
  }

  // 2. Instant stage: fast batch, zero presentBuildStep/inspectRide/settle
  {
    let presented = 0;
    let inspected = 0;
    const stage: Stage = {
      instant: true,
      focus: async () => {},
      setHighlight: async () => {},
      presentBuildStep: async () => {
        presented++;
      },
      inspectRide: async () => {
        inspected++;
      },
      hold: () => () => {},
      canAutoPan: () => true,
      canIdle: () => true,
    };
    const { client } = makeMockIpc();
    const started = await startDraft(
      { client, getGrid: async () => grid, stage, segmentsByType: segs, pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false } },
      site,
      { name: "Instant Coaster" },
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const liftOpt = started.view.options[0]!;
    await started.session.addElement(liftOpt.choice);
    const fin = await started.session.finish({ name: "Instant Coaster", openImmediately: true });
    assert.equal(fin.ok, true);
    assert.equal(presented, 0);
    assert.equal(inspected, 0);
  }

  // 3. MotorStage demolish cursor & inspectRide(rideId, "measurements") via FakeGame
  {
    const game = new FakeGame();
    game.rides.push({ id: 77, name: "Choreo Coaster", price: [20, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });
    const cursorMoves: string[] = [];
    const link: MotorLink = {
      onEvent: game.onEvent.bind(game),
      request: async (method, params) => {
        if (method === "motor_cursor") {
          const c = (params as MotorCursorParams).cursor;
          if (c) cursorMoves.push(c);
        }
        return game.request(method, params);
      },
    };
    const clientProxy = {
      getRides: game.getRides.bind(game),
      getStaff: game.getStaff.bind(game),
      getSnapshot: game.getSnapshot.bind(game),
      getResearch: game.getResearch.bind(game),
      getGuestsSummary: game.getGuestsSummary.bind(game),
      executeBatch: game.executeBatch.bind(game),
      setHighlight: async () => ({ applied: true }),
      focusCamera: async () => ({ applied: true }),
    } as unknown as IpcClient;

    const notes: string[] = [];
    const motorEngine = new MotorEngine({ client: link, getSpeed: () => 40, rng: () => 0.5 });
    await motorEngine.init();
    const stage = new MotorStage(clientProxy, motorEngine, {
      rng: () => 0.5,
      onNote: (m) => notes.push(m),
    });

    await stage.presentBuildStep(
      { kind: "demolish", tile: { x: 8, y: 8 }, z: 112, call: { action: "trackremove", args: {} }, usesRide: true },
      { index: 0, total: 1 },
    );
    assert.ok(cursorMoves.includes("bulldozer"), "demolish build step must select bulldozer cursor");

    await stage.inspectRide(77, "measurements", 20);
    assert.deepEqual(notes, []);
    assert.ok(game.clicks.includes("ride.tab_7"), "inspectRide('measurements') must click Measurements tab (tab_7)");
    assert.equal(game.isOpen("ride", 77), true);
    await stage.settle();
    assert.equal(game.isOpen("ride", 77), false, "settle() must close the inspected ride window");
    assert.equal(game.clicks.at(-1), "ride.close");
    motorEngine.dispose();
  }
});

test("CoasterDraftSession notices a ride built beside the draft after it was opened", async () => {
  const segs = makeOfflineSegments();
  const grid = makeParkGrid(48, 48, 112);
  grid.applyTiles(
    Array.from({ length: 12 }, (_, i) => ({
      ...grid.get(12 + i, 13)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 0b0101,
    })),
  );
  const spec = makeOfflineSpec();
  const rideItem = {
    category: "rollercoaster",
    rideType: spec.rideType,
    objectIndex: 0,
    identifier: "rct2.ride.co1",
    legacyIdentifier: "CO1",
    name: "Junior Coaster",
  };
  const site = planCustomCoasterStationSites(grid, rideItem, spec, segs, { maxSites: 1 })[0]!;
  assert.ok(site, "Expected an offline station site");

  const around: { tracks: RideTrackPieceInfo[]; heatCells: [] } = { tracks: [], heatCells: [] };
  let reads = 0;
  const started = await startDraft(
    {
      client: makeMockIpc().client,
      getGrid: async () => grid,
      stage: new HeadlessStage(),
      segmentsByType: segs,
      pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false },
      readSurroundings: async () => {
        reads++;
        return around;
      },
    },
    site,
    { name: "Neighbourly" },
  );
  assert.equal(started.ok, true);
  if (!started.ok) return;
  const nearMisses = (view: CoasterBuilderView) => view.options.filter((o) => o.label.includes("Track near-miss"));
  assert.equal(reads, 1);
  assert.equal(nearMisses(started.view).length, 0, "nothing stands beside the draft yet");

  // Someone builds a line of track one tile to the side of the draft, all the way along it.
  const { origin } = site;
  const fwd = dirDelta(origin.direction);
  const side = dirDelta((origin.direction + 1) & 3);
  around.tracks = Array.from({ length: 24 }, (_, k) => ({
    rideId: 5,
    rideType: spec.rideType,
    type: TrackElemType.FLAT,
    x: origin.x + tileToWorld(fwd.dx * k + side.dx),
    y: origin.y + tileToWorld(fwd.dy * k + side.dy),
    z: origin.z,
    direction: origin.direction,
    station: null,
    hasChain: false,
    brakeSpeed: 0,
  }));

  const next = await started.session.addElement(1);
  assert.equal(next.ok, true, next.message);
  assert.equal(reads, 2, "the surroundings are read again for each new set of options");
  assert.ok(nearMisses(next.draft!).length > 0, "the new neighbour earns near-miss stars");
});

test("a tunnel suggestion crosses a ridge, survives undo and yields to simulator warnings", async () => {
  const grid = makeParkGrid();
  const segmentsByType = makeOfflineSegments();
  for (let x = 12; x < 24; x++) Object.assign(grid.get(x, 13)!, { hasPath: true, pathZ: 112, pathEdges: 5 });
  const spec = makeOfflineSpec();
  const [site] = planCustomCoasterStationSites(grid, {
    category: "rollercoaster", rideType: spec.rideType, objectIndex: 0,
    identifier: "rct2.ride.co1", legacyIdentifier: "CO1", name: "Junior Coaster",
  }, spec, segmentsByType, { maxSites: 1 });
  assert.ok(site);
  const { client } = makeMockIpc();
  const started = await startDraft({
    client, segmentsByType, getGrid: async () => grid, stage: new HeadlessStage(),
    pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false },
  }, site, { name: "Daylight" });
  assert.ok(started.ok);
  const { session, view } = started;
  const straight = view.options.find(o => o.macroId === "straight_2")!;
  assert.ok(straight);
  const { dx, dy } = dirDelta(view.head.direction);
  for (let i = 3; i <= 5; i++) {
    grid.get(view.head.x / 32 + dx * i, view.head.y / 32 + dy * i)!.surfaceZ = view.head.z + 64;
  }
  const first = await session.addElement(straight.choice);
  assert.ok(first.ok);
  const crossing = first.draft!.options.find(o => o.label.includes("Through tunnel (3 covered tiles)"));
  assert.ok(crossing, JSON.stringify(first.draft!.options.map(o => o.label)));
  assert.ok(crossing.label.includes("★"));
  assert.ok(first.draft!.options.filter(o => o.kind === "macro").length <= 8);
  const built = await session.addElement(crossing.choice);
  assert.ok(built.ok);
  assert.equal(built.draft!.pieceCount, first.draft!.pieceCount + 5);
  const undo = await session.undoElements(1);
  assert.ok(undo.ok);
  assert.deepEqual(undo.draft!.head, first.draft!.head);
  assert.ok(undo.draft!.options.some(o => o.label === crossing.label));
  const enter = undo.draft!.options.find(o => o.macroId === "straight_2")!;
  const inside = await session.addElement(enter.choice);
  assert.ok(inside.draft!.options.some(o => o.label.includes("Exit tunnel")));
  client.coasterSimulate = async req => ({ ...simOk(req.pieces.length), stalled: true });
  const unsafe = await session.undoElements(1);
  assert.ok(unsafe.ok);
  assert.ok(!unsafe.draft!.options.some(o => o.macroId?.startsWith("tunnel_")));
});

function departureFixture() {
  const grid = makeParkGrid();
  const segmentsByType = makeOfflineSegments();
  segmentsByType.set(TrackElemType.BRAKES, { ...segmentsByType.get(TrackElemType.FLAT)!, type: TrackElemType.BRAKES });
  for (let x = 12; x < 24; x++) Object.assign(grid.get(x, 13)!, { hasPath: true, pathZ: 112, pathEdges: 5 });
  const spec = makeOfflineSpec([...segmentsByType.keys()]);
  const [site] = planCustomCoasterStationSites(grid, {
    category: "rollercoaster", rideType: spec.rideType, objectIndex: 0,
    identifier: "rct2.ride.co1", legacyIdentifier: "CO1", name: "Junior Coaster",
  }, spec, segmentsByType, { maxSites: 1 });
  assert.ok(site);
  const { client, executedActions } = makeMockIpc();
  const deps = {
    client, segmentsByType, getGrid: async () => grid, stage: new HeadlessStage(),
    pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false },
  };
  return { deps, grid, site, executedActions };
}

test("station preflight rejects standing trees and native departure conflicts before ride creation", async () => {
  const { deps, grid, site, executedActions } = departureFixture();
  const first = site.stationTiles[0]!;
  const tile = grid.get(first.x, first.y)!;
  tile.hasScenery = true;
  assert.equal(await CoasterDraftSession.canStart(deps, site), false);
  tile.hasScenery = false;
  assert.equal(await CoasterDraftSession.canStart(deps, site), true);
  let probes = 0;
  deps.client.coasterSimulate = async req => {
    assert.equal(req.excludeRideId, undefined);
    assert.ok(req.pieces.length > site.stationTiles.length);
    probes++;
    return { ...simOk(req.pieces.length), placementError: "Redwood Tree" };
  };
  assert.equal((await startDraft(deps, site)).ok, false);
  assert.ok(probes > 0);
  assert.deepEqual(executedActions, []);
});

test("launch speeds are given in mph and kept within the ride's range", async () => {
  const { deps, site, executedActions } = departureFixture();
  site.spec = { ...site.spec, modes: [RideMode.CONTINUOUS_CIRCUIT, RideMode.POWERED_LAUNCH], launchSpeedMin: 7, launchSpeedMax: 27 };
  const simulated: unknown[] = [];
  deps.client.coasterSimulate = async req => {
    simulated.push(req.launchSpeed);
    return simOk(req.pieces.length);
  };
  const started = await startDraft(deps, site);
  assert.ok(started.ok);
  // Nothing sets the speed of a chain-lift coaster, so a later change to launch mode starts from the engine's value.
  assert.ok((await started.session.tune({ mode: "powered_launch" })).ok);
  assert.ok(!executedActions.some(c => c.action === "ridesetsetting" && c.args.setting === RideSetSetting.OPERATION));
  assert.equal(simulated.at(-1), 12);

  for (const [mph, setting, shown] of [[50, 22, 49], [25, 11, 24], [100, 27, 60], [5, 7, 15]]) {
    const tuned = await started.session.tune({ launchSpeedMph: mph });
    assert.match(tuned.message, new RegExp(`launch=${shown}mph`));
    assert.deepEqual(executedActions.at(-1)!.args, { ride: 77, setting: RideSetSetting.OPERATION, value: setting });
    assert.equal(simulated.at(-1), setting);
  }
});

test("a blocked replacement loses its menu entry and hint without removing live track", async () => {
  const { deps, site, executedActions } = departureFixture();
  let blocked = false;
  deps.client.coasterSimulate = async req => {
    const sim = simOk(req.pieces.length);
    if (req.pieces.some(p => p.type === TrackElemType.BRAKES)) {
      assert.equal(req.excludeRideId, 77);
      assert.equal(req.ignoreClearance, false);
      if (blocked) sim.placementError = "Redwood Tree";
    } else if (req.pieces.at(-1)?.type === TrackElemType.FLAT) sim.stationOverspeed = true;
    return sim;
  };
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const straight = start.view.options.find(o => o.macroId === "straight_2")!;
  const built = await start.session.addElement(straight.choice);
  assert.ok(built.ok);
  const fix = built.draft!.fixes.find(f => f.kind === "add_station_brakes");
  assert.ok(fix);
  blocked = true;
  const count = executedActions.length;
  const result = await start.session.applyFix(fix.fixId);
  assert.equal(result.ok, false);
  assert.equal(executedActions.length, count);
  assert.deepEqual(result.draft!.fixes, []);
  const warning = result.draft!.diagnostics.find(d => d.kind === "station_overspeed");
  assert.ok(warning);
  assert.doesNotMatch(warning.message, /brake run/);
});

test("an obstructed wider turn leaves the valid trim brake fix numbered first", async () => {
  const { deps, site } = departureFixture();
  const E = TrackElemType;
  const wide = [E.LEFT_QUARTER_TURN_5_TILES, E.RIGHT_QUARTER_TURN_5_TILES];
  const tight = [E.LEFT_QUARTER_TURN_3_TILES, E.RIGHT_QUARTER_TURN_3_TILES];
  for (const [i, type] of wide.entries()) {
    const turn = deps.segmentsByType.get(tight[i]!)!;
    deps.segmentsByType.set(type, { ...turn, type, endX: turn.endX * 2, endY: turn.endY * 2 });
    site.spec.supportedTrackTypes.push(type);
  }
  let rejected = 0;
  deps.client.coasterSimulate = async req => {
    const sim = simOk(req.pieces.length);
    sim.completedCircuit = false;
    const last = req.pieces.at(-1)!;
    if (wide.some(t => t === last.type)) {
      rejected++;
      sim.placementError = "Redwood Tree";
    } else if (tight.some(t => t === last.type) && !req.pieces.some(p => p.type === E.BRAKES)) {
      sim.pieceStats.push({
        pieceIndex: req.pieces.length - 1, visited: true, entrySpeedMph: 34, exitSpeedMph: 32,
        minSpeedMph: 32, maxSpeedMph: 34, maxVerticalG: 1, minVerticalG: 1, maxLateralG: 3.5,
      });
    }
    return sim;
  };
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const straight = start.view.options.find(o => o.macroId === "straight_2")!;
  const first = await start.session.addElement(straight.choice);
  const turn = first.draft!.options.find(o => o.macroId?.endsWith("_90_tight"))!;
  assert.ok(turn);
  rejected = 0;
  const second = await start.session.addElement(turn.choice);
  assert.ok(rejected > 0);
  assert.deepEqual(second.draft!.fixes.map(f => [f.fixId, f.kind]), [[1, "add_trim_brakes"]]);
  assert.doesNotMatch(second.draft!.diagnostics[0]!.message, /widen/);
  assert.ok((await start.session.applyFix(1)).ok);
});

test("pending station clearance does not hide a separate tree on the first lift tile", async () => {
  const { deps, grid, site } = departureFixture();
  const { dx, dy } = dirDelta(site.origin.direction);
  const end = site.stationTiles.at(-1)!;
  const tree = grid.get(end.x + dx, end.y + dy)!;
  tree.hasScenery = true;
  tree.spans = [{ kind: "large_scenery", baseZ: tree.surfaceZ, clearanceZ: tree.surfaceZ + 160 }];
  assert.equal(await CoasterDraftSession.canStart(deps, site, true), false);
  tree.spans = [];
  tree.hasScenery = false;
  assert.equal(await CoasterDraftSession.canStart(deps, site, true), true);
});

test("a station losing all departures after preflight is removed", async () => {
  const { deps, site, executedActions } = departureFixture();
  deps.client.coasterSimulate = async req => ({
    ...simOk(req.pieces.length),
    ...(req.excludeRideId === 77 && req.pieces.length > 4 ? { placementError: "blocked" } : {}),
  });
  assert.equal((await startDraft(deps, site)).ok, false);
  assert.ok(executedActions.some(c => c.action === "ridecreate"));
  assert.equal(executedActions.at(-1)?.action, "ridedemolish");
});

test("a launch-only coaster rejects continuous circuit before sending any settings", async () => {
  const { deps, site, executedActions } = departureFixture();
  site.spec.defaultMode = RideMode.LIM_POWERED_LAUNCH;
  site.spec.modes = [RideMode.LIM_POWERED_LAUNCH];
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const before = executedActions.length;
  const result = await start.session.tune({ mode: "continuous_circuit", trains: 2 });
  assert.equal(result.ok, false);
  assert.match(result.message, /continuous_circuit.*not supported/);
  assert.equal(executedActions.length, before);
  assert.equal(result.draft?.mode, "powered_launch");
  assert.equal(result.draft?.numTrains, start.view.numTrains);
});

test("block-sectioned circuit is supported and tuning reports only successful settings", async () => {
  const { deps, site, executedActions } = departureFixture();
  site.spec.defaultMode = RideMode.POWERED_LAUNCH;
  site.spec.modes = [RideMode.POWERED_LAUNCH, RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED];
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const switched = await start.session.tune({ mode: "continuous_circuit" });
  assert.ok(switched.ok);
  assert.equal(switched.draft?.mode, "continuous_circuit");
  assert.equal(executedActions.at(-1)?.args.setting, RideSetSetting.MODE);
  assert.equal(executedActions.at(-1)?.args.value, RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED);

  deps.client.executeBatch = async () => ({
    completedCount: 1,
    results: [{ ok: false, error: 1, cost: 0 }, { ok: true, error: 0, cost: 0 }],
  });
  const partial = await start.session.tune({ mode: "powered_launch", trains: 2 });
  assert.equal(partial.draft?.mode, "continuous_circuit");
  assert.equal(partial.draft?.numTrains, 2);
  assert.match(partial.message, /Tuned coaster settings \(trains=2\)/);
  assert.match(partial.message, /Failed.*mode=powered_launch/);
});

/** Accept only the first piece in the next matching batch. Rollback goes through normally. */
function failSecondPiece(client: IpcClient, action: "trackplace" | "trackremove") {
  const execute = client.executeBatch;
  client.executeBatch = async calls => {
    if (calls[0]?.action !== action) return execute(calls);
    assert.ok(calls.length > 1);
    client.executeBatch = execute;
    const result = await execute(calls.slice(0, 1));
    result.results.push({ ok: false, cost: 0, error: 1 });
    return result;
  };
}

test("a partial placement and a failed undo leave draft history available for retry", async () => {
  const { deps, site, executedActions } = departureFixture();
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const { session, view } = start;
  failSecondPiece(deps.client, "trackplace");
  const straight = () => session.getView().options.find(o => o.macroId === "straight_2")!.choice;
  const failed = await session.addElement(straight());
  assert.equal(failed.ok, false);
  assert.deepEqual(executedActions.slice(-2).map(c => c.action), ["trackplace", "trackremove"]);
  assert.deepEqual(failed.draft!.head, view.head);
  assert.equal(failed.draft!.sectionCount, 0);
  assert.equal(failed.draft!.pieceCount, view.pieceCount);
  assert.ok(failed.draft!.stepId > view.stepId);

  const added = await session.addElement(straight());
  assert.ok(added.ok);
  failSecondPiece(deps.client, "trackremove");
  const retained = await session.undoElements(1);
  assert.equal(retained.ok, false);
  assert.deepEqual(executedActions.slice(-2).map(c => c.action), ["trackremove", "trackplace"]);
  assert.deepEqual(retained.draft!.head, added.draft!.head);
  assert.equal(retained.draft!.sectionCount, 1);
  assert.equal(retained.draft!.pieceCount, view.pieceCount + 2);
  const undone = await session.undoElements(1);
  assert.ok(undone.ok);
  assert.deepEqual(undone.draft!.head, view.head);
  assert.equal(undone.draft!.pieceCount, view.pieceCount);
});

test("a failed automatic closure rolls back its prefix and can finish on retry", async () => {
  const { deps, site, executedActions } = departureFixture();
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const added = await start.session.addElement(start.view.options[0]!.choice);
  assert.ok(added.ok && added.draft?.canCloseNow);
  failSecondPiece(deps.client, "trackplace");
  const finish = { name: "Retry", openImmediately: true };
  const blocked = await start.session.finish(finish);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.draft!.isClosed, false);
  assert.equal(blocked.draft!.pieceCount, added.draft.pieceCount);
  assert.deepEqual(blocked.draft!.head, added.draft.head);
  assert.deepEqual(executedActions.slice(-2).map(c => c.action), ["trackplace", "trackremove"]);
  const retried = await start.session.finish(finish);
  assert.ok(retried.ok, retried.message);
  assert.equal(retried.rideId, 77);
});

test("missing station track blocks finishing before any doorway or status action", async () => {
  const { deps, site, executedActions } = departureFixture();
  const start = await startDraft(deps, site);
  assert.ok(start.ok);
  const added = await start.session.addElement(start.view.options[0]!.choice);
  assert.ok(added.ok && added.draft?.canCloseNow);
  const tracks = deps.client.getRideTracks.bind(deps.client);
  deps.client.getRideTracks = async () => ({ pieces: (await tracks()).pieces.slice(1) });
  const mark = executedActions.length;
  const result = await start.session.finish({ name: "Incomplete", openImmediately: true });
  assert.equal(result.ok, false);
  assert.match(result.message, /Station track is missing/);
  assert.ok(result.draft);
  assert.ok(!executedActions.slice(mark).some(c =>
    ["rideentranceexitplace", "footpathplace", "ridesetstatus"].includes(c.action)));
});
