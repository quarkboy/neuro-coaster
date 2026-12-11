import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  TrackElemType,
  manhattan,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type InventedRideInfo,
  type RideTrackPieceInfo,
  type TileSummary,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import {
  computePieceTimeline,
  evaluateMacroAttractors,
  findDuelingNearMisses,
  orderRideTrackPieces,
  planSyncedParallelStationSites,
  scanSpatialAttractors,
} from "../packages/orchestrator/src/coaster/index.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import {
  TRANSPORT_DEFAULT_PRICE_TENTHS,
  planTransportRideRoutes,
} from "../packages/orchestrator/src/solver/transport.ts";
import { walkTrack } from "../packages/orchestrator/src/solver/track-walker.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";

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

function makeOfflineSpec(supportedTypes: number[]): CoasterRideSpec {
  return {
    rideType: 52,
    rideObject: 0,
    hasTrack: true,
    isCoaster: true,
    supportedTrackTypes: supportedTypes,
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

test("planTransportRideRoutes builds a 2-station closed loop with 4 huts/paths and low fare", () => {
  const grid = makeGrid(48, 48);
  const pathPatch: TileSummary[] = [];
  for (let x = 8; x <= 38; x++) {
    pathPatch.push({ ...grid.get(x, 24)!, hasPath: true, pathZ: 112, pathEdges: 0b0101 });
  }
  grid.applyTiles(pathPatch);

  const segs = makeOfflineSegments();
  const spec = makeOfflineSpec([...segs.keys()]);
  const rideItem: InventedRideInfo = {
    category: "transport",
    rideType: 6,
    objectIndex: 0,
    identifier: "rct2.ride.mono1",
    name: "Monorail",
  };
  const proposals = planTransportRideRoutes(
    grid,
    rideItem,
    spec,
    segs,
    { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false },
    {},
    { maxProposals: 2, minStationDist: 10 },
  );

  assert.ok(proposals.length >= 1, "Expected at least one 2-station transport loop proposal");
  const p = proposals[0]!;
  assert.equal(p.plan.kind, "transport_ride");
  const hutSteps = p.plan.steps.filter((s) => s.kind === "entrance" || s.kind === "exit");
  assert.equal(hutSteps.length, 4);
  assert.deepEqual(
    hutSteps.map((s) => s.call.args.station).sort(),
    [0, 0, 1, 1],
  );
  const priceStep = p.plan.steps.find((s) => s.call.action === "ridesetprice");
  assert.equal(priceStep?.call.args.price, TRANSPORT_DEFAULT_PRICE_TENTHS);
  assert.ok(manhattan(p.station1, p.station2) >= 10);
});

test("scanSpatialAttractors and evaluateMacroAttractors detect loop eyes, headchoppers, water skims, and near-misses", () => {
  const grid = makeGrid(32, 32, 112);
  grid.applyTiles([
    { ...grid.get(15, 15)!, hasPath: true, pathZ: 112 },
    { ...grid.get(18, 15)!, waterHeight: 128, surfaceZ: 96 },
  ]);

  const tracks: RideTrackPieceInfo[] = [
    {
      rideId: 7,
      rideType: 52,
      type: E.LEFT_VERTICAL_LOOP,
      x: tileToWorld(10),
      y: tileToWorld(10),
      z: 112,
      direction: 2, // facing +X -> eye at (12, 10)
      station: null,
      hasChain: false,
      brakeSpeed: 0,
    },
    {
      rideId: 8,
      rideType: 52,
      type: E.FLAT,
      x: tileToWorld(22),
      y: tileToWorld(20),
      z: 144,
      direction: 2,
      station: null,
      hasChain: false,
      brakeSpeed: 0,
    },
  ];

  const attractors = scanSpatialAttractors(grid, tracks, [{ cellX: 1, cellY: 1, count: 25 }], 99);
  const loopHit = evaluateMacroAttractors([{ x: 12, y: 10, lowZ: 136, highZ: 168 }], attractors);
  assert.equal(loopHit?.kind, "loop_eye");

  const headchopperHit = evaluateMacroAttractors([{ x: 15, y: 15, lowZ: 144, highZ: 176 }], attractors);
  assert.equal(headchopperHit?.kind, "midway_headchopper");

  const waterHit = evaluateMacroAttractors([{ x: 18, y: 15, lowZ: 136, highZ: 168 }], attractors);
  assert.equal(waterHit?.kind, "water_skim");

  const trackHit = evaluateMacroAttractors([{ x: 22, y: 20, lowZ: 144, highZ: 176 }], attractors);
  assert.equal(trackHit?.kind, "track_near_miss");
});

test("dueling helpers order tracks, place outer-hut parallel stations, and time simultaneous near-misses", () => {
  const segs = makeOfflineSegments();
  const originA = { x: tileToWorld(14), y: tileToWorld(16), z: 112, direction: 2 };
  const layoutTypes = [
    E.BEGIN_STATION,
    E.MIDDLE_STATION,
    E.MIDDLE_STATION,
    E.END_STATION,
    E.FLAT,
    E.FLAT,
  ];
  const walkedA = walkTrack(layoutTypes, segs, originA)!;
  const piecesA: RideTrackPieceInfo[] = walkedA.pieces.map((wp, i) => ({
    rideId: 1,
    rideType: 52,
    type: layoutTypes[i]!,
    x: wp.x,
    y: wp.y,
    z: wp.z,
    direction: wp.direction,
    station: i < 4 ? 0 : null,
    hasChain: false,
    brakeSpeed: 0,
  }));

  const ordered = orderRideTrackPieces(piecesA, segs);
  assert.ok(ordered);
  assert.equal(ordered.ordered.length, layoutTypes.length);

  // Partner pieces B running 1 tile south in lockstep vs offset time
  const simMock: CoasterSimResult = {
    ok: true,
    completedCircuit: true,
    reachedEnd: true,
    stalled: false,
    crashed: false,
    stationOverspeed: false,
    ticksSimulated: 100,
    rideTimeSeconds: 5,
    rideLengthMeters: 30,
    maxSpeedMph: 20,
    averageSpeedMph: 12,
    headSpeedMph: 15,
    maxPositiveVerticalG: 2,
    maxNegativeVerticalG: 0,
    maxLateralG: 1,
    drops: 1,
    highestDropMeters: 5,
    inversions: 0,
    totalAirTimeHundredths: 0,
    pieceStats: layoutTypes.map((_, i) => ({
      pieceIndex: i,
      visited: true,
      entrySpeedMph: 12,
      exitSpeedMph: 12,
      minSpeedMph: 12,
      maxSpeedMph: 12,
      maxVerticalG: 1,
      minVerticalG: 1,
      maxLateralG: 0,
    })),
  };

  const timelineA = computePieceTimeline(ordered.ordered, simMock, segs);
  const timelineB = timelineA.map((pt) => ({ ...pt, y: pt.y + 32 }));
  const hit = findDuelingNearMisses(timelineB, timelineA, "Duel A", 4);
  assert.ok(hit, "Lockstep parallel track should register a dueling near-miss");

  const delayedB = timelineB.map((pt) => ({ ...pt, tSeconds: pt.tSeconds + 5.0 }));
  const miss = findDuelingNearMisses(delayedB, timelineA, "Duel A", 4);
  assert.equal(miss, null, "Desynchronized pass (> 1.5s apart) should not trigger a near-miss");

  // Parallel station placement check
  const grid = makeGrid(48, 48, 112);
  grid.applyTiles([
    ...Array.from({ length: 10 }, (_, k) => ({
      ...grid.get(12 + k, 13)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 0b0101,
    })),
    // Occupy Partner A's tiles & north entrance huts so parallel chooses South side (y=17)
    ...walkedA.pieces.map((wp) => ({
      ...grid.get(worldToTile(wp.x), worldToTile(wp.y))!,
      hasTrack: true,
    })),
    { ...grid.get(15, 15)!, hasEntrance: true },
    { ...grid.get(16, 15)!, hasEntrance: true },
  ]);

  const rideItem: InventedRideInfo = {
    category: "rollercoaster",
    rideType: 52,
    objectIndex: 0,
    identifier: "rct2.ride.wrc",
    name: "Wooden Coaster",
  };
  const parallel = planSyncedParallelStationSites(grid, rideItem, makeOfflineSpec([...segs.keys()]), originA, segs);
  assert.ok(parallel.length >= 1, "Expected parallel synced station site on unobstructed side");
  assert.equal(worldToTile(parallel[0]!.origin.y), 17);
  assert.equal(parallel[0]!.entrance.y, 18, "Entrance hut must face outward away from partner");
});

test("Live headless OpenRCT2 builds 2-station Monorail and synchronized parallel dueling coasters", async () => {
  const config = loadConfig();
  const srv = await MockNeuroServer.start();
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: `ws://127.0.0.1:${srv.port}`,
    ipcRequestTimeoutMs: 20_000,
    launch: {
      userDataPath: path.join(config.rootDir, "run/test-tactics-user"),
      ipcPort: 19863,
      hostPort: 11904,
    },
    settings: {
      autoPauseOnModal: false,
    },
  });

  try {
    await session.connect();
    await session.startDirector();
    await srv.waitForFrame((f) => f.command === "actions/register");

    // Take sufficient loan to build both a 2-station Monorail and a pair of dueling coasters
    let idx = srv.frames.length;
    srv.sendAction("t-loan", "manage_finances", { loan_delta_dollars: 30000 });
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("finances"), idx, 15_000);

    // 1. Transport ride browse & 2-station build
    idx = srv.frames.length;
    srv.sendAction("t-browse-tr", "start_build", { category: "transport_ride" });
    const trCat = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Available transport_ride"),
      idx,
      15_000,
    );
    assert.ok(String(trCat.data?.message).includes("1."), "Expected unlocked transport ride in Crazy Castle");

    idx = srv.frames.length;
    srv.sendAction("t-propose-tr", "start_build", { category: "transport_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, 15_000);
    const trMenu = session.director.getActiveMenu()!;
    assert.ok(trMenu.proposals.length >= 1, "Expected at least one 2-station transport route");

    idx = srv.frames.length;
    srv.sendAction("t-commit-tr", "choose_site", { menu_id: trMenu.menuId, choice: 1, name: "Castle Express" });
    const trCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Castle Express"),
      idx,
      15_000,
    );
    assert.equal(session.director.getMode(), "PARK_DIRECTOR", `Transport finish msg: ${String(trCtx.data?.message)}`);

    const monorail = (await session.ipc.getRides()).find((r) => r.name === "Castle Express");
    assert.ok(monorail, "Castle Express transport ride must exist");
    assert.equal(monorail.status, "open");
    assert.equal(monorail.stations.length, 2, "Transport ride must have 2 distinct stations");
    assert.equal(monorail.stations[0]?.hasEntrance && monorail.stations[0]?.hasExit, true);
    assert.equal(monorail.stations[1]?.hasEntrance && monorail.stations[1]?.hasExit, true);
    assert.ok((monorail.price[0] ?? 99) <= TRANSPORT_DEFAULT_PRICE_TENTHS);

    // Helper to draft & finish a short custom coaster cleanly
    const buildQuickCoaster = async (name: string, syncWithRideId?: number): Promise<number> => {
      let stepIdx = srv.frames.length;
      srv.sendAction(`start-${name}`, "start_build", {
        category: "custom_coaster",
        item_number: 1,
        ...(syncWithRideId !== undefined ? { sync_with_ride_id: syncWithRideId } : {}),
      });
      await srv.waitForFrame((f) => f.command === "actions/force", stepIdx, 20_000);
      const menu = session.director.getActiveMenu()!;
      assert.ok(menu.proposals.length >= 1, `Expected valid station sites for ${name}`);

      stepIdx = srv.frames.length;
      srv.sendAction(`site-${name}`, "choose_site", { menu_id: menu.menuId, choice: 1, name });
      let forceFrame = await srv.waitForFrame(
        (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
        stepIdx,
        20_000,
      );
      let draft = session.director.getActiveCoasterDraft()!;
      const rideId = draft.rideId;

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
        stepIdx = srv.frames.length;
        srv.sendAction(`add-${name}-${i}`, "add_element", { step_id: draft.stepId, choice: picked.choice });
        forceFrame = await srv.waitForFrame(
          (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
          stepIdx,
          20_000,
        );
        draft = session.director.getActiveCoasterDraft()!;
      }

      assert.equal(draft.isClosed, true, `${name} should close cleanly`);
      stepIdx = srv.frames.length;
      srv.sendAction(`fin-${name}`, "finish_coaster", { name, open_immediately: true });
      const ctx = await srv.waitForFrame(
        (f) => f.command === "context" && String(f.data?.message).includes(name),
        stepIdx,
        20_000,
      );
      if (syncWithRideId !== undefined) {
        assert.ok(String(ctx.data?.message).includes("Synchronized"), `Expected sync note, got: ${String(ctx.data?.message)}`);
      }
      return rideId;
    };

    // 2. Build Duel A, then Duel B synchronized alongside Duel A
    const duelAId = await buildQuickCoaster("Duel A");
    const duelBId = await buildQuickCoaster("Duel B", duelAId);

    const rides = await session.ipc.getRides();
    const rideA = rides.find((r) => r.id === duelAId)!;
    const rideB = rides.find((r) => r.id === duelBId)!;
    assert.equal(rideA.status, "open");
    assert.equal(rideB.status, "open");

    const stA = rideA.stations[0]!;
    const stB = rideB.stations[0]!;
    assert.equal(stA.z, stB.z, "Parallel synchronized stations must match height");
    assert.equal(
      manhattan({ x: worldToTile(stA.x), y: worldToTile(stA.y) }, { x: worldToTile(stB.x), y: worldToTile(stB.y) }),
      1,
      "Synced stations must sit 1 tile apart laterally",
    );

    const tracks = await session.ipc.getRideTracks();
    assert.ok(tracks.pieces.some((p) => p.rideId === duelAId));
    assert.ok(tracks.pieces.some((p) => p.rideId === duelBId));
  } finally {
    await session.close();
    await srv.close();
  }
});
