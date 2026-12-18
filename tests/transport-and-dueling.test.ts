import assert from "node:assert/strict";
import test from "node:test";
import {
  dirDelta,
  RideMode,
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
} from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import {
  evaluateMacroAttractors,
  planAttractorApproaches,
  scanSpatialAttractors,
} from "../packages/orchestrator/src/coaster/attractors.ts";
import { buildOccupiedSpans } from "../packages/orchestrator/src/coaster/catalog.ts";
import {
  computePieceTimeline,
  findDuelingNearMisses,
  mirrorTrackPieceType,
  orderRideTrackPieces,
  planSyncedParallelStationSites,
  planTwinCoasterTrack,
} from "../packages/orchestrator/src/coaster/dueling.ts";
import {
  planCustomCoasterStationSites,
  replanCustomCoasterStationSite,
} from "../packages/orchestrator/src/coaster/station-sites.ts";
import {
  TRANSPORT_DEFAULT_PRICE_TENTHS,
  isPointToPointTransport,
  planTransportRideRoutes,
  planTransportRouteAt,
} from "../packages/orchestrator/src/coaster/transport.ts";
import type { BuildPlan } from "../packages/orchestrator/src/solver/build-plan.ts";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import { pathTileToActionCall } from "../packages/orchestrator/src/solver/pathfinder.ts";
import { walkTrack } from "../packages/orchestrator/src/solver/track-walker.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import path from "node:path";
import { withLiveDirector } from "./helpers/live-session.ts";
import { parseOptions } from "./helpers/menu.ts";
import { makeOfflineSegments, makeOfflineSpec, makeParkGrid } from "./helpers/offline-world.ts";
import { needsGame } from "./helpers/needs-game.ts";

const E = TrackElemType;

test("planTransportRideRoutes builds a 2-station closed loop with 4 huts/paths and low fare", () => {
  const grid = makeParkGrid(48, 48);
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
  const lengths = /queues (\d+) and (\d+) tiles/.exec(p.summary);
  assert.ok(lengths);
  assert.equal(Number(lengths[1]) + Number(lengths[2]), p.plan.queueTiles);
  const hutSteps = p.plan.steps.filter((s) => s.kind === "entrance" || s.kind === "exit");
  assert.equal(hutSteps.length, 4);
  assert.deepEqual(
    hutSteps.map((s) => s.call.args.station).sort(),
    [0, 0, 1, 1],
  );
  const priceStep = p.plan.steps.find((s) => s.call.action === "ridesetprice");
  assert.equal(priceStep?.call.args.price, TRANSPORT_DEFAULT_PRICE_TENTHS);
  const [s1, s2] = p.stations.map(({ origin }) => ({ x: worldToTile(origin.x), y: worldToTile(origin.y) }));
  assert.ok(manhattan(s1!, s2!) >= 10);
});

/** A 48x48 grid with one straight footpath across the middle. */
function makeGridWithMidway(): TileGrid {
  const grid = makeParkGrid(48, 48);
  const pathPatch: TileSummary[] = [];
  for (let x = 8; x <= 38; x++) {
    pathPatch.push({ ...grid.get(x, 24)!, hasPath: true, pathZ: 112, pathEdges: 0b0101 });
  }
  grid.applyTiles(pathPatch);
  return grid;
}

const TEST_PATH_STYLE = { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false };
const tileSet = (tiles: ReadonlyArray<{ x: number; y: number }>): Set<string> => new Set(tiles.map((t) => `${t.x},${t.y}`));

test("planTransportRouteAt replans the same two stations on a changed map, or reports the site gone", () => {
  const grid = makeGridWithMidway();
  const segs = makeOfflineSegments();
  const spec = makeOfflineSpec([...segs.keys()]);
  const rideItem: InventedRideInfo = {
    category: "transport",
    rideType: 6,
    objectIndex: 0,
    identifier: "rct2.ride.mono1",
    name: "Monorail",
  };
  const [proposal] = planTransportRideRoutes(grid, rideItem, spec, segs, TEST_PATH_STYLE, {}, { maxProposals: 1 });
  assert.ok(proposal, "Expected a transport route to replan");
  const replan = (g: TileGrid) => planTransportRouteAt(g, rideItem, spec, segs, TEST_PATH_STYLE, proposal.stations);

  // Unchanged map: the replan is the same build.
  assert.deepEqual(replan(grid)?.plan.steps, proposal.plan.steps);

  // Something lands on the track between the stations: same stations, track routed around it.
  const [s1, s2] = proposal.stations;
  const fixed = tileSet([...s1.stationTiles, s1.entrance, s1.exit, ...s2.stationTiles, s2.entrance, s2.exit]);
  const pathTiles = tileSet(
    proposal.plan.steps.filter((st) => st.kind === "path" || st.kind === "queue").map((st) => st.tile!),
  );
  const trackOnly = proposal.plan.steps
    .filter((st) => st.kind === "track")
    .map((st) => st.tile!)
    .filter((t) => !pathTiles.has(`${t.x},${t.y}`))
    .filter((t) => [...s1.stationTiles, ...s2.stationTiles].every((st) => manhattan(st, t) >= 5));
  const blocked = trackOnly[Math.floor(trackOnly.length / 2)];
  assert.ok(blocked, "Expected a mid-route track tile to block");
  assert.ok(!fixed.has(`${blocked.x},${blocked.y}`));

  const withObstacle = makeGridWithMidway();
  withObstacle.applyTiles([{ ...withObstacle.get(blocked.x, blocked.y)!, owned: false }]);
  const rerouted = replan(withObstacle);
  assert.ok(rerouted, "Route should be replanned around a mid-route obstacle");
  assert.deepEqual(rerouted.plan.site, proposal.plan.site);
  assert.deepEqual(rerouted.stations[1].stationTiles, proposal.stations[1].stationTiles);
  assert.ok(!tileSet(rerouted.plan.footprint).has(`${blocked.x},${blocked.y}`), "Replanned route must avoid the obstacle");
  assert.notDeepEqual(rerouted.plan.steps, proposal.plan.steps);

  // Something lands on a station: the route cannot be built here any more.
  const stationTile = s2.stationTiles[1]!;
  const withBlockedStation = makeGridWithMidway();
  withBlockedStation.applyTiles([
    { ...withBlockedStation.get(stationTile.x, stationTile.y)!, hasPath: true, pathZ: 112 },
  ]);
  assert.equal(replan(withBlockedStation), null);
});

test("replanCustomCoasterStationSite keeps the station in place, reroutes its paths, or reports the site gone", () => {
  const grid = makeGridWithMidway();
  const segs = makeOfflineSegments();
  const spec = makeOfflineSpec([...segs.keys()]);
  const rideItem: InventedRideInfo = {
    category: "rollercoaster",
    rideType: 52,
    objectIndex: 0,
    identifier: "rct2.ride.test",
    name: "Test Coaster",
  };
  const [site] = planCustomCoasterStationSites(grid, rideItem, spec, segs, { maxSites: 1 });
  assert.ok(site, "Expected a station site to replan");

  // Unchanged map: same station, same paths.
  const same = replanCustomCoasterStationSite(grid, site, segs);
  assert.ok(same);
  assert.deepEqual(same.origin, site.origin);
  assert.deepEqual(same.queue, site.queue);
  assert.deepEqual(same.exitPath, site.exitPath);

  // A planned path tile is taken: the station stays, the paths go another way.
  const pathTile = [...site.exitPath, ...site.queue].find((t) => !grid.get(t.x, t.y)!.hasPath);
  if (pathTile) {
    const withObstacle = makeGridWithMidway();
    withObstacle.applyTiles([{ ...withObstacle.get(pathTile.x, pathTile.y)!, hasScenery: true }]);
    const rerouted = replanCustomCoasterStationSite(withObstacle, site, segs);
    if (rerouted) {
      assert.deepEqual(rerouted.origin, site.origin);
      assert.deepEqual(rerouted.entrance, site.entrance);
      assert.ok(!tileSet([...rerouted.queue, ...rerouted.exitPath]).has(`${pathTile.x},${pathTile.y}`));
    }
  }

  // The entrance hut tile is taken: the site is gone.
  const withBlockedHut = makeGridWithMidway();
  withBlockedHut.applyTiles([
    { ...withBlockedHut.get(site.entrance.x, site.entrance.y)!, hasPath: true, pathZ: 112 },
  ]);
  assert.equal(replanCustomCoasterStationSite(withBlockedHut, site, segs), null);
});

test("scanSpatialAttractors takes loop eyes and near-misses from each piece's real footprint", () => {
  const grid = makeParkGrid(32, 32, 112);
  grid.applyTiles([
    { ...grid.get(15, 15)!, hasPath: true, pathZ: 112 },
    { ...grid.get(18, 15)!, waterHeight: 128, surfaceZ: 96 },
    // A water level under the land is not water to skim.
    { ...grid.get(19, 15)!, waterHeight: 96, surfaceZ: 112 },
  ]);

  // The vertical loop as the game describes it: in along x, up, over the top on two lanes, and back down.
  const segs = makeOfflineSegments();
  segs.set(E.LEFT_VERTICAL_LOOP, {
    type: E.LEFT_VERTICAL_LOOP,
    beginZ: 0,
    endZ: 0,
    endX: -32,
    endY: -32,
    beginDirection: 0,
    endDirection: 0,
    elements: [
      { x: 0, y: 0, z: 0 },
      { x: -32, y: 0, z: 16 },
      { x: -64, y: 0, z: 32 },
      { x: -32, y: 0, z: 120 },
      { x: -32, y: -32, z: 120 },
      { x: 0, y: 0, z: 120 },
      { x: 0, y: -32, z: 120 },
      { x: 32, y: -32, z: 32 },
      { x: 0, y: -32, z: 16 },
      { x: -32, y: -32, z: 0 },
    ],
  });

  const piece = (rideId: number, type: number, x: number, y: number, z: number): RideTrackPieceInfo => ({
    rideId,
    type,
    x: tileToWorld(x),
    y: tileToWorld(y),
    z,
    direction: 0,
    station: null,
    hasChain: false,
    brakeSpeed: 0,
  });
  const tracks = [
    piece(7, E.LEFT_VERTICAL_LOOP, 10, 10, 112),
    // Covers (22,20), (21,20) and (21,19).
    piece(8, E.LEFT_QUARTER_TURN_3_TILES, 22, 20, 144),
  ];

  const attractors = scanSpatialAttractors(grid, tracks, [{ cellX: 1, cellY: 1, count: 25 }], segs, 99);

  // The eye is the four tiles the loop crosses twice, between the track below and the track overhead.
  const eyes = attractors.filter((a) => a.kind === "loop_eye");
  assert.deepEqual(
    eyes.map((a) => `${a.x},${a.y}`).sort(),
    ["10,10", "10,9", "9,10", "9,9"],
  );
  assert.deepEqual(
    eyes.find((a) => a.x === 10 && a.y === 10),
    { ...eyes[0]!, x: 10, y: 10, minZ: 144, maxZ: 232 },
  );
  assert.equal(eyes.find((a) => a.x === 9 && a.y === 10)?.minZ, 160, "higher where the track below is already climbing");
  assert.equal(evaluateMacroAttractors([{ x: 10, y: 9, lowZ: 168, highZ: 200 }], attractors)?.kind, "loop_eye");
  // Two tiles on from the loop's first tile is its climb, not its eye.
  assert.equal(evaluateMacroAttractors([{ x: 8, y: 10, lowZ: 168, highZ: 200 }], attractors)?.kind, "track_near_miss");

  const headchopperHit = evaluateMacroAttractors([{ x: 15, y: 15, lowZ: 144, highZ: 176 }], attractors);
  assert.equal(headchopperHit?.kind, "midway_headchopper");

  const waterHit = evaluateMacroAttractors([{ x: 18, y: 15, lowZ: 136, highZ: 168 }], attractors);
  assert.equal(waterHit?.kind, "water_skim");
  assert.equal(evaluateMacroAttractors([{ x: 19, y: 15, lowZ: 136, highZ: 168 }], attractors), null);

  const trackHit = evaluateMacroAttractors([{ x: 22, y: 20, lowZ: 144, highZ: 176 }], attractors);
  assert.equal(trackHit?.kind, "track_near_miss");
  // Beside the far end of the turn, two tiles from where the piece starts.
  const farEndHit = evaluateMacroAttractors([{ x: 20, y: 18, lowZ: 144, highZ: 176 }], attractors);
  assert.equal(farEndHit?.kind, "track_near_miss");

  // A piece whose shape is unknown still counts where it starts.
  const unknown = scanSpatialAttractors(grid, [piece(8, 9999, 5, 5, 144)], [], segs);
  assert.deepEqual(
    unknown.filter((a) => a.kind === "track_near_miss").map((a) => [a.x, a.y]),
    [[5, 5]],
  );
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
      entryTick: i * 10,
      exitSpeedMph: 12,
      minSpeedMph: 12,
      maxSpeedMph: 12,
      maxVerticalG: 1,
      minVerticalG: 1,
      maxLateralG: 0,
    })),
  };

  const timelineA = computePieceTimeline(ordered.ordered, simMock);
  assert.equal(timelineA.length, ordered.ordered.length);

  // A train that stalls part-way has no timeline beyond the last piece it reached.
  const stalled = {
    ...simMock,
    pieceStats: simMock.pieceStats.map((st, i) => (i >= 6 ? { ...st, visited: false, entryTick: undefined } : st)),
  };
  assert.equal(computePieceTimeline(ordered.ordered, stalled).length, 6);
  const timelineB = timelineA.map((pt) => ({ ...pt, y: pt.y + 32 }));
  const hit = findDuelingNearMisses(timelineB, timelineA, "Duel A", 4);
  assert.ok(hit, "Lockstep parallel track should register a dueling near-miss");

  const delayedB = timelineB.map((pt) => ({ ...pt, tSeconds: pt.tSeconds + 5.0 }));
  const miss = findDuelingNearMisses(delayedB, timelineA, "Duel A", 4);
  assert.equal(miss, null, "Desynchronized pass (> 1.5s apart) should not trigger a near-miss");

  // Parallel station placement check
  const grid = makeParkGrid(48, 48, 112);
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

  // The room Neuro is told about is counted on the map.
  const { origin, stationTiles, openBuildTiles } = parallel[0]!;
  const { dx, dy } = dirDelta(origin.direction);
  const end = stationTiles.at(-1)!;
  grid.applyTiles([7, 8, 9].map(k => ({ ...grid.get(end.x + dx * k, end.y + dy * k)!, hasTrack: true })));
  const [crowded] = planSyncedParallelStationSites(grid, rideItem, makeOfflineSpec([...segs.keys()]), originA, segs);
  assert.equal(crowded!.openBuildTiles, openBuildTiles - 3);
});

test("Live headless OpenRCT2 builds 2-station Monorail and synchronized parallel dueling coasters", needsGame(), async () => {
  const game = {
    userDir: "run/test-transport-user",
    ipcPort: 19863,
    hostPort: 11904,
    settings: { autoPauseOnModal: false },
  };
  await withLiveDirector(game, async ({ session, srv }) => {
    // Take sufficient loan to build both a 2-station Monorail and a pair of dueling coasters
    let idx = srv.frames.length;
    srv.sendAction("t-loan", "manage_finances", { loan_delta_dollars: 30000 });
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("finances"), idx, 15_000);
    await srv.waitForReady(idx);

    // 1. Transport ride browse & 2-station build
    idx = srv.frames.length;
    srv.sendAction("t-browse-tr", "start_build", { category: "transport_ride" });
    const trCat = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Available transport_ride"),
      idx,
      15_000,
    );
    assert.ok(String(trCat.data?.message).includes("1."), "Expected unlocked transport ride in Crazy Castle");
    await srv.waitForReady(idx);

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
    await srv.waitForReady(idx);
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
      if (syncWithRideId !== undefined) {
        // The partner is simulated as it is really set up; without a timeline there would be no dueling stars at all.
        const partner = (await session.ipc.getRides()).find((r) => r.id === syncWithRideId)!;
        assert.ok(partner.operation && partner.operation.liftHillSpeed > 0, "the plugin reports how the partner runs");
        const payload = menu.proposals[0]!.payload as { syncPartner?: { timeline: unknown[] } };
        assert.ok((payload.syncPartner?.timeline.length ?? 0) > 4, "the partner's train has a timeline round its track");
      }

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
      await srv.waitForReady(stepIdx);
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
  });
});

test("Live headless OpenRCT2 refuses a transport route or coaster station whose site was built on after the menu opened", needsGame(), async () => {
  const game = {
    userDir: "run/test-transport-replan-user",
    ipcPort: 19865,
    hostPort: 11906,
    settings: { autoPauseOnModal: false },
  };
  await withLiveDirector(game, async ({ session, srv }) => {
    const pathStyle = await resolveFootpathStyle(session.ipc);

    /** Lays a footpath on the first of `tiles` that takes one, as another player would. */
    const buildOn = async (tiles: ReadonlyArray<{ x: number; y: number }>): Promise<void> => {
      const grid = await session.world.getGrid();
      for (const t of tiles) {
        const z = grid.get(t.x, t.y)!.surfaceZ;
        const call = pathTileToActionCall(
          { x: t.x, y: t.y, baseZ: z, exitZ: z, slopeType: 0, slopeDirection: 0, isQueue: false },
          pathStyle,
        );
        if ((await session.ipc.executeBatch([call])).results[0]?.ok) return;
      }
      assert.fail("Could not place a blocking footpath on any station tile");
    };

    const openMenu = async (category: string, options: { keep_running?: boolean } = {}) => {
      const idx = srv.frames.length;
      srv.sendAction(`propose-${category}`, "start_build", { category, item_number: 1, ...options });
      await srv.waitForFrame((f) => f.command === "actions/force", idx, 20_000);
      return session.director.getActiveMenu()!;
    };

    const chooseExpectingGone = async (menu: { menuId: number }, name: string): Promise<void> => {
      const ridesBefore = (await session.ipc.getRides()).length;
      const idx = srv.frames.length;
      srv.sendAction(`commit-${name}`, "choose_site", { menu_id: menu.menuId, choice: 1, name });
      const ctx = await srv.waitForFrame(
        (f) => f.command === "context" && /Could not (build|place)/.test(String(f.data?.message)),
        idx,
        20_000,
      );
      assert.match(String(ctx.data?.message), /site changed and is no longer buildable/);
      assert.equal((await session.ipc.getRides()).length, ridesBefore, "A refused build must leave no ride behind");
      assert.equal(session.director.getActiveCoasterDraft(), null);
    };

    // 1. Transport route: block its first station.
    const trMenu = await openMenu("transport_ride");
    const trPlan = (trMenu.proposals[0]!.payload as { plan: BuildPlan }).plan;
    await buildOn(trPlan.steps.filter((s) => s.kind === "track").slice(0, 4).map((s) => s.tile!));
    await chooseExpectingGone(trMenu, "Blocked Express");

    if (session.director.getMode() === "PLACEMENT_MODE") {
      const idx = srv.frames.length;
      srv.sendAction("cancel-tr", "cancel_build", {});
      await srv.waitForFrame((f) => f.command === "action/result", idx, 10_000);
    }
    // The failure is reported before the build has finished cleaning up.
    await session.director.idle();

    // 2. Custom coaster station: block a station tile (the first four proposal tiles).
    // Drafting pauses the game by default, which would refuse the other player's path too.
    const ccMenu = await openMenu("custom_coaster", { keep_running: true });
    await buildOn(ccMenu.proposals[0]!.tiles.slice(0, 4));
    await chooseExpectingGone(ccMenu, "Blocked Coaster");
  });
});

test("Chairlift point-to-point transport, verified attractor approaches, and mirrored twin coasters work offline", () => {
  const segs = makeOfflineSegments();
  segs.set(E.LEFT_QUARTER_TURN_1_TILE, {
    type: E.LEFT_QUARTER_TURN_1_TILE,
    beginZ: 0,
    endZ: 0,
    endX: 0,
    endY: 0,
    beginDirection: 0,
    endDirection: 3,
    elements: [{ x: 0, y: 0, z: 0 }],
  });
  segs.set(E.RIGHT_QUARTER_TURN_1_TILE, {
    type: E.RIGHT_QUARTER_TURN_1_TILE,
    beginZ: 0,
    endZ: 0,
    endX: 0,
    endY: 0,
    beginDirection: 0,
    endDirection: 1,
    elements: [{ x: 0, y: 0, z: 0 }],
  });

  // 1. Chairlift: stationToStation mode, 1-tile turns, open point-to-point route (no return leg).
  const chairSpec: CoasterRideSpec = {
    ...makeOfflineSpec([
      E.FLAT,
      E.END_STATION,
      E.BEGIN_STATION,
      E.MIDDLE_STATION,
      E.UP_25,
      E.FLAT_TO_UP_25,
      E.UP_25_TO_FLAT,
      E.DOWN_25,
      E.FLAT_TO_DOWN_25,
      E.DOWN_25_TO_FLAT,
      E.LEFT_QUARTER_TURN_1_TILE,
      E.RIGHT_QUARTER_TURN_1_TILE,
    ]),
    rideType: 18,
    isCoaster: false,
    modes: [RideMode.STATION_TO_STATION],
    defaultMode: RideMode.STATION_TO_STATION,
    flags: { ...makeOfflineSpec().flags, chainLift: false },
  };
  assert.equal(isPointToPointTransport(chairSpec), true);

  const grid = makeGridWithMidway();
  const chairRide: InventedRideInfo = {
    category: "transport",
    rideType: 18,
    objectIndex: 0,
    identifier: "rct2.ride.clift1",
    name: "Chairlift",
  };
  const chairRoutes = planTransportRideRoutes(grid, chairRide, chairSpec, segs, TEST_PATH_STYLE, {}, { maxProposals: 2 });
  assert.ok(chairRoutes.length >= 1, "Expected Chairlift point-to-point transport route");
  assert.match(chairRoutes[0]!.summary, /point-to-point/);
  const stationCount = chairRoutes[0]!.plan.steps.filter(
    (s) => s.call.action === "trackplace" && s.call.args.trackType === E.BEGIN_STATION,
  ).length;
  assert.equal(stationCount, 2, "Point-to-point Chairlift must have exactly two stations");

  // 2. Verified attractor approach search into a water skim target + tick-exact timeline check.
  const skimGrid = makeGridWithMidway();
  skimGrid.applyTiles([{ ...skimGrid.get(22, 16)!, waterHeight: 128, surfaceZ: 96 }]);
  const attractors = scanSpatialAttractors(skimGrid, [], [], segs);
  const spec = makeOfflineSpec([...segs.keys()]);
  const origin = { x: tileToWorld(14), y: tileToWorld(16), z: 112, direction: 2 };
  const head = { x: tileToWorld(18), y: tileToWorld(16), z: 144, direction: 2 };
  const approaches = planAttractorApproaches(
    skimGrid,
    head,
    origin,
    spec,
    segs,
    buildOccupiedSpans([]),
    attractors,
  );
  assert.ok(approaches.length >= 1, "Expected a verified approach into the nearby water skim");
  assert.equal(approaches[0]!.kind, "water_skim");
  assert.ok(approaches[0]!.badge.includes("est. Excitement"));
  assert.ok(approaches[0]!.pieces.length >= 2 && approaches[0]!.pieces.length <= 6);

  // 3. mirrorTrackPieceType + planTwinCoasterTrack closed mirrored circuit + exact entryTick timeline.
  assert.equal(mirrorTrackPieceType(E.LEFT_QUARTER_TURN_3_TILES), E.RIGHT_QUARTER_TURN_3_TILES);
  assert.equal(mirrorTrackPieceType(E.RIGHT_VERTICAL_LOOP), E.LEFT_VERTICAL_LOOP);

  const partnerTypes = [
    E.BEGIN_STATION,
    E.MIDDLE_STATION,
    E.MIDDLE_STATION,
    E.END_STATION,
    E.FLAT,
    E.LEFT_QUARTER_TURN_3_TILES,
    E.FLAT,
    E.LEFT_QUARTER_TURN_3_TILES,
    E.FLAT,
    E.FLAT,
    E.FLAT,
    E.FLAT,
    E.FLAT,
    E.LEFT_QUARTER_TURN_3_TILES,
    E.FLAT,
    E.LEFT_QUARTER_TURN_3_TILES,
  ];
  const partnerWalk = walkTrack(partnerTypes, segs, origin)!;
  assert.equal(partnerWalk.end.x, origin.x);
  assert.equal(partnerWalk.end.y, origin.y);
  const partnerPieces: CoasterSimPieceInput[] = partnerWalk.pieces.map((wp, i) => ({
    type: partnerTypes[i]!,
    x: wp.x,
    y: wp.y,
    z: wp.z,
    direction: wp.direction,
  }));

  const twinGrid = makeParkGrid(48, 48, 112);
  const twinOrigin = { x: origin.x, y: origin.y + tileToWorld(1), z: origin.z, direction: 2 };
  const twinStationTypes = [E.BEGIN_STATION, E.MIDDLE_STATION, E.MIDDLE_STATION, E.END_STATION];
  const twinStation = walkTrack(twinStationTypes, segs, twinOrigin)!;
  const mirrored = planTwinCoasterTrack(
    twinGrid,
    partnerPieces,
    twinStation.end,
    twinOrigin,
    spec,
    segs,
    buildOccupiedSpans(twinStation.pieces.flatMap((p) => p.tiles)),
    "mirrored",
  );
  assert.ok(mirrored, "Mirrored twin circuit must close cleanly");
  assert.deepEqual(mirrored.next, twinOrigin);

  const tickTimeline = computePieceTimeline(
    partnerPieces.slice(0, 5),
    {
      ok: true,
      completedCircuit: true,
      reachedEnd: true,
      stalled: false,
      crashed: false,
      stationOverspeed: false,
      ticksSimulated: 100,
      rideTimeSeconds: 5,
      rideLengthMeters: 20,
      maxSpeedMph: 20,
      averageSpeedMph: 12,
      headSpeedMph: 15,
      maxPositiveVerticalG: 2,
      maxNegativeVerticalG: 0,
      maxLateralG: 0,
      drops: 0,
      highestDropMeters: 0,
      inversions: 0,
      totalAirTimeHundredths: 0,
      pieceStats: partnerPieces.slice(0, 5).map((_, i) => ({
        pieceIndex: i,
        visited: true,
        entrySpeedMph: 12,
        exitSpeedMph: 12,
        minSpeedMph: 12,
        maxSpeedMph: 12,
        maxVerticalG: 1,
        minVerticalG: 1,
        maxLateralG: 0,
        entryTick: i * 40,
      })),
    },
  );
  assert.deepEqual(
    tickTimeline.map((p) => p.tSeconds),
    [0, 1, 2, 3, 4],
  );
});

test("Live headless OpenRCT2 builds 2-station Miniature Railway and Chairlift routes", needsGame(), async () => {
  const buildTransportInScenario = async (
    scenarioFilename: string,
    userDir: string,
    ipcPort: number,
    hostPort: number,
    expectedName: string,
    expectedLabelFragment: RegExp,
  ) => {
    const scenarioPath = path.resolve(loadConfig().rootDir, "vendor/rct2/Scenarios", scenarioFilename);
    await withLiveDirector(
      {
        scenarioPath,
        userDir,
        ipcPort,
        hostPort,
        settings: { autoPauseOnModal: false },
      },
      async ({ session, srv }) => {
        let idx = srv.frames.length;
        srv.sendAction("loan", "manage_finances", { loan_delta_dollars: 30000 });
        await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("finances"), idx, 15_000);
        await srv.waitForReady(idx);

        idx = srv.frames.length;
        srv.sendAction("cat", "start_build", { category: "transport_ride" });
        const catCtx = await srv.waitForFrame(
          (f) => f.command === "context" && String(f.data?.message).includes("Available transport_ride"),
          idx,
          15_000,
        );
        assert.match(String(catCtx.data?.message), expectedLabelFragment);
        await srv.waitForReady(idx);

        idx = srv.frames.length;
        srv.sendAction("prop", "start_build", { category: "transport_ride", item_number: 1 });
        await srv.waitForFrame((f) => f.command === "actions/force", idx, 20_000);
        const menu = session.director.getActiveMenu()!;
        assert.ok(menu.proposals.length >= 1, `Expected transport route proposals in ${scenarioFilename}`);

        idx = srv.frames.length;
        srv.sendAction("build", "choose_site", { menu_id: menu.menuId, choice: 1, name: expectedName });
        const builtCtx = await srv.waitForFrame(
          (f) => f.command === "context" && String(f.data?.message).includes(expectedName),
          idx,
          20_000,
        );
        assert.equal(String(builtCtx.data?.message).includes("Built"), true);

        const ride = (await session.ipc.getRides()).find((r) => r.name === expectedName);
        assert.ok(ride, `Expected ${expectedName} in rides`);
        assert.equal(ride.status, "open");
        assert.equal(ride.stations.length, 2);
        assert.equal(ride.stations.every((st) => st.hasEntrance && st.hasExit), true);
      },
    );
  };

  await buildTransportInScenario(
    "Electric Fields.SC6",
    "run/test-minirail-user",
    19867,
    11908,
    "Field Railway",
    /Steam Trains/,
  );
  await buildTransportInScenario(
    "Alpine Adventures.SC6",
    "run/test-chairlift-user",
    19868,
    11909,
    "Alpine Lift",
    /point-to-point transport/,
  );
});
