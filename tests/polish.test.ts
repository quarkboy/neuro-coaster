import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  RctColour,
  RideSetAppearanceType,
  TrackElemType,
  type CameraFocusParams,
  type CoasterRideSpec,
  type CoasterSimResult,
  type EngineActionCall,
  type ExecuteBatchResult,
  type MotorCursorParams,
  type TileSummary,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { CoasterDraftSession, planCustomCoasterStationSites } from "../packages/orchestrator/src/coaster/index.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { MotorEngine, type MotorLink } from "../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../packages/orchestrator/src/motor/motor-stage.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import { SettingsStore } from "../packages/orchestrator/src/session/settings.ts";
import {
  withRideOptions,
  type BuildPlan,
  type BuildStep,
} from "../packages/orchestrator/src/solver/build-plan.ts";
import {
  COLOR_THEME_PALETTES,
  buildRideAppearanceCalls,
  resolveColorTheme,
} from "../packages/orchestrator/src/solver/color-themes.ts";
import type { BuildStepContext, FocusSource, RideInspectPage, Stage } from "../packages/orchestrator/src/stage/stage.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { FakeGame } from "./helpers/fake-game.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeStubCoasterDraft } from "./helpers/stub-engine.ts";

const E = TrackElemType;

function makeGrid(width = 48, height = 48, defaultZ = 112): TileGrid {
  const tiles: TileSummary[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      tiles.push({
        x,
        y,
        surfaceZ: defaultZ,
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
        spans: [],
      });
    }
  }
  return new TileGrid(width, height, tiles);
}

function makeOfflineSegments(): Map<number, TrackSegmentInfo> {
  const segs: TrackSegmentInfo[] = [
    { type: E.FLAT, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.END_STATION, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.BEGIN_STATION, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.MIDDLE_STATION, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.UP_25, beginZ: 0, endZ: 16, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.FLAT_TO_UP_25, beginZ: 0, endZ: 8, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.UP_25_TO_FLAT, beginZ: 0, endZ: 8, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.DOWN_25, beginZ: 16, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.FLAT_TO_DOWN_25, beginZ: 8, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.DOWN_25_TO_FLAT, beginZ: 8, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    {
      type: E.LEFT_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: -32,
      beginDirection: 0,
      endDirection: 3,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: -32, z: 0 }],
    },
    {
      type: E.RIGHT_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: 32,
      beginDirection: 0,
      endDirection: 1,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: 32, z: 0 }],
    },
  ];
  return new Map(segs.map((s) => [s.type, s]));
}

function makeOfflineSpec(): CoasterRideSpec {
  return {
    rideType: 52,
    rideObject: 0,
    hasTrack: true,
    isCoaster: true,
    supportedTrackTypes: [
      E.FLAT,
      E.BEGIN_STATION,
      E.MIDDLE_STATION,
      E.END_STATION,
      E.UP_25,
      E.FLAT_TO_UP_25,
      E.UP_25_TO_FLAT,
      E.DOWN_25,
      E.FLAT_TO_DOWN_25,
      E.DOWN_25_TO_FLAT,
      E.LEFT_QUARTER_TURN_3_TILES,
      E.RIGHT_QUARTER_TURN_3_TILES,
    ],
    modes: [1],
    defaultMode: 1,
    liftSpeedMin: 4,
    liftSpeedMax: 8,
    liftSpeedDefault: 5,
    minCarsPerTrain: 1,
    maxCarsPerTrain: 6,
    maxHeight: 20,
    clearanceHeight: 4,
    flags: {
      chainLift: true,
      steepLift: false,
      bankedCurves: false,
      brakes: false,
      blockBrakes: false,
      boosters: false,
      verticalLoop: false,
      corkscrew: false,
      steepSlopes: false,
      helix: false,
    },
  };
}

function parseOptions(state: string): Array<{ choice: number; text: string }> {
  return state
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\d+)\.\s+(.+)$/);
      return m ? { choice: Number.parseInt(m[1], 10), text: m[2]! } : null;
    })
    .filter((x): x is { choice: number; text: string } => x !== null);
}

test("color themes resolve valid palettes, build appearance calls, and inject before open in BuildPlan", () => {
  const neon = resolveColorTheme("neon");
  assert.deepEqual(neon, COLOR_THEME_PALETTES.neon);
  assert.equal(neon.trackMain, RctColour.BRIGHT_PURPLE);

  const randomPalette = resolveColorTheme("random", () => 0.42);
  for (const val of Object.values(randomPalette)) {
    assert.ok(Number.isInteger(val) && val >= 0 && val <= 31, `Expected valid 0..31 RCT colour, got ${val}`);
  }

  const calls = buildRideAppearanceCalls(9, "goth");
  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.map((c) => [c.args.type, c.args.value]),
    [
      [RideSetAppearanceType.TRACK_COLOUR_MAIN, RctColour.BLACK],
      [RideSetAppearanceType.TRACK_COLOUR_ADDITIONAL, RctColour.BORDEAUX_RED],
      [RideSetAppearanceType.TRACK_COLOUR_SUPPORTS, RctColour.DARK_PURPLE],
      [RideSetAppearanceType.VEHICLE_COLOUR_BODY, RctColour.BLACK],
      [RideSetAppearanceType.VEHICLE_COLOUR_TRIM, RctColour.SATURATED_RED],
      [RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY, RctColour.GREY],
    ],
  );

  const plan: BuildPlan = {
    kind: "flat_ride",
    label: "Merry-Go-Round",
    site: { x: 10, y: 10 },
    rotation: 0,
    baseZ: 112,
    footprint: [{ x: 10, y: 10 }],
    ride: { rideType: 33, rideObject: 0 },
    steps: [
      { kind: "track", tile: { x: 10, y: 10 }, z: 112, call: { action: "trackplace", args: {} }, usesRide: true },
      { kind: "configure", call: { action: "ridesetname", args: { name: "Merry-Go-Round" } }, usesRide: true },
      { kind: "open", call: { action: "ridesetstatus", args: { status: 1 } }, usesRide: true },
    ],
    queueTiles: 1,
    exitTiles: 1,
  };

  const themed = withRideOptions(plan, { name: "Neon Round", colorTheme: "neon" });
  const actions = themed.steps.map((s) => s.call.action);
  assert.deepEqual(actions, [
    "trackplace",
    "ridesetname",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetstatus",
  ]);
  assert.equal(themed.steps[1]?.call.args.name, "Neon Round");
  assert.equal(themed.steps[2]?.call.args.value, RctColour.BRIGHT_PURPLE);
});

test("ParkDirector forwards color_theme on choose_site and finish_coaster without action churn", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore({ autoPauseOnModal: false }) });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const regIdx = srv.frames.length;

    // 1. Flat ride commit forwards color_theme
    let idx = srv.frames.length;
    srv.sendAction("p-start-flat", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const flatMenu = director.getActiveMenu()!;

    idx = srv.frames.length;
    srv.sendAction("p-site-flat", "choose_site", {
      menu_id: flatMenu.menuId,
      choice: 1,
      name: "Pastel Carousel",
      color_theme: "pastel",
    });
    const flatRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-site-flat", idx);
    assert.equal(flatRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Pastel Carousel"), idx);
    assert.equal(engine.commits[0]?.colorTheme, "pastel");

    // 2. Reject invalid color_theme by schema validation
    idx = srv.frames.length;
    srv.sendAction("p-start-co", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const coMenu = director.getActiveMenu()!;

    idx = srv.frames.length;
    srv.sendAction("p-bad-theme", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      color_theme: "ultraviolet",
    });
    const badRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-bad-theme", idx);
    assert.equal(badRes.data?.success, false);

    // 3. Valid custom_coaster choose_site + finish_coaster both forward color_theme
    idx = srv.frames.length;
    srv.sendAction("p-site-co", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      name: "Timber Wolf",
      color_theme: "wood",
    });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
    );
    assert.equal(engine.commits[1]?.colorTheme, "wood");
    engine.coasterDraft = makeStubCoasterDraft({ isClosed: true });

    idx = srv.frames.length;
    srv.sendAction("p-fin-co", "finish_coaster", {
      name: "Nightfall",
      open_immediately: true,
      color_theme: "goth",
    });
    const finRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-fin-co", idx);
    assert.equal(finRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Nightfall"), idx);
    assert.equal(engine.coasterEvents.includes("finish:Nightfall:true:false:goth"), true);

    const churn = srv.frames
      .slice(regIdx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churn, []);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("CoasterDraftSession drives Stage choreography when non-instant and MotorStage handles demolish + inspectRide", async () => {
  const segs = makeOfflineSegments();
  const grid = makeGrid(48, 48, 112);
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
      coasterCapabilities: async () => ({ available: true, version: 1 }),
      coasterSimulate: async (req: { pieces: unknown[] }) => simOk(req.pieces.length),
      coasterExportTd6: async () => ({ ok: false, error: "disabled" }),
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
    const started = await CoasterDraftSession.start(
      { client, getGrid: async () => grid, stage, segmentsByType: segs, pathStyle: { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false } },
      site,
      { name: "Choreo Coaster", colorTheme: "classic" },
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;

    assert.equal(presentedKinds.filter((k) => k === "track").length, 4, "station pieces presented one by one");
    assert.equal(
      executedActions.some((a) => a.action === "ridesetappearance" && a.args.value === RctColour.BRIGHT_RED),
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
    const fin = await started.session.finish({ name: "Choreo Coaster", openImmediately: true, colorTheme: "neon" });
    assert.equal(fin.ok, true);
    assert.ok(presentedKinds.includes("entrance"));
    assert.ok(presentedKinds.includes("exit"));
    assert.ok(presentedKinds.includes("path") || presentedKinds.includes("queue"));
    assert.ok(performed.some((a) => a.action === "ridesetappearance" && a.args.value === RctColour.BRIGHT_PURPLE));
    assert.deepEqual(inspected, [{ rideId: 77, page: "measurements" }]);
    assert.equal(settled, 1);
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
    const started = await CoasterDraftSession.start(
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

test("Live headless OpenRCT2 applies color_theme palettes on flat rides and custom coasters", async () => {
  const config = loadConfig();
  const srv = await MockNeuroServer.start();
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: `ws://127.0.0.1:${srv.port}`,
    ipcRequestTimeoutMs: 20_000,
    launch: {
      userDataPath: path.join(config.rootDir, "run/test-polish-user"),
      ipcPort: 19864,
      hostPort: 11905,
    },
    settings: {
      autoPauseOnModal: false,
    },
  });

  try {
    await session.connect();
    await session.startDirector();
    await srv.waitForFrame((f) => f.command === "actions/register");

    let idx = srv.frames.length;
    srv.sendAction("p-loan", "manage_finances", { loan_delta_dollars: 25000 });
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("finances"), idx, 15_000);

    // 1. Flat ride built with color_theme: "neon"
    idx = srv.frames.length;
    srv.sendAction("p-flat-propose", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, 15_000);
    const flatMenu = session.director.getActiveMenu()!;
    assert.ok(flatMenu.proposals.length >= 1);

    idx = srv.frames.length;
    srv.sendAction("p-flat-commit", "choose_site", {
      menu_id: flatMenu.menuId,
      choice: 1,
      name: "Neon Spin",
      color_theme: "neon",
    });
    const flatCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Neon Spin"),
      idx,
      15_000,
    );
    assert.ok(String(flatCtx.data?.message).includes("[neon theme]"), `Got: ${String(flatCtx.data?.message)}`);

    const neonRide = (await session.ipc.getRides()).find((r) => r.name === "Neon Spin");
    assert.ok(neonRide);
    assert.equal(neonRide.status, "open");
    assert.deepEqual(neonRide.colourScheme, {
      main: RctColour.BRIGHT_PURPLE,
      additional: RctColour.BRIGHT_PINK,
      supports: RctColour.BLACK,
    });

    // 2. Custom coaster drafted with "wood", finished with "goth"
    idx = srv.frames.length;
    srv.sendAction("p-co-propose", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, 15_000);
    const coMenu = session.director.getActiveMenu()!;
    assert.ok(coMenu.proposals.length >= 1);

    idx = srv.frames.length;
    srv.sendAction("p-co-site", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      name: "Cedar Start",
      color_theme: "wood",
    });
    let forceFrame = await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
      15_000,
    );
    let draft = session.director.getActiveCoasterDraft()!;
    const coasterId = draft.rideId;

    const stationRide = (await session.ipc.getRides()).find((r) => r.id === coasterId)!;
    assert.deepEqual(stationRide.colourScheme, {
      main: RctColour.SATURATED_BROWN,
      additional: RctColour.LIGHT_BROWN,
      supports: RctColour.DARK_BROWN,
    });

    for (let i = 0; i < 6 && !draft.isClosed; i++) {
      const opts = parseOptions(String(forceFrame.data?.state ?? ""));
      const closeOpt = opts.find((o) => /Close circuit/i.test(o.text));
      const picked =
        draft.sectionCount >= 2 && closeOpt
          ? closeOpt
          : draft.sectionCount === 0
            ? (opts.find((o) => /lift/i.test(o.text)) ?? opts[0]!)
            : draft.sectionCount === 1
              ? (opts.find((o) => /drop/i.test(o.text)) ?? opts[0]!)
              : (opts.find((o) => !/Close circuit|\[WARN:/i.test(o.text)) ?? closeOpt ?? opts[0]!);
      const stepIdx = srv.frames.length;
      srv.sendAction(`p-co-add-${i}`, "add_element", { step_id: draft.stepId, choice: picked.choice });
      forceFrame = await srv.waitForFrame(
        (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
        stepIdx,
        15_000,
      );
      draft = session.director.getActiveCoasterDraft()!;
    }
    assert.equal(draft.isClosed, true);

    idx = srv.frames.length;
    srv.sendAction("p-co-fin", "finish_coaster", {
      name: "Obsidian Fang",
      open_immediately: true,
      color_theme: "goth",
    });
    const coCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Obsidian Fang"),
      idx,
      15_000,
    );
    assert.ok(String(coCtx.data?.message).includes("[goth theme]"), `Got: ${String(coCtx.data?.message)}`);

    const finishedRide = (await session.ipc.getRides()).find((r) => r.id === coasterId)!;
    assert.equal(finishedRide.status, "open");
    assert.equal(finishedRide.name, "Obsidian Fang");
    assert.deepEqual(finishedRide.colourScheme, {
      main: RctColour.BLACK,
      additional: RctColour.BORDEAUX_RED,
      supports: RctColour.DARK_PURPLE,
    });
  } finally {
    await session.close();
    await srv.close();
  }
});
