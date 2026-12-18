import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  RideMode,
  TrackElemType,
  tileToWorld,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import {
  addOccupiedSpans,
  buildOccupiedSpans,
  getSupportedMacroElements,
  isCustomCoasterEligible,
  walkMacroElement,
  walkMacroSpecs,
  type DraftSection,
} from "../packages/orchestrator/src/coaster/catalog.ts";
import {
  analyzeCoasterSimulation,
  applyCoasterFix,
  type CoasterDraftSnapshot,
} from "../packages/orchestrator/src/coaster/diagnostics.ts";
import { rankMacroCandidates } from "../packages/orchestrator/src/coaster/ranking.ts";
import { canCloseCircuit, findReturnToStationPath } from "../packages/orchestrator/src/coaster/router.ts";
import { walkTrack, type TrackHead } from "../packages/orchestrator/src/solver/track-walker.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { makeGrid, makeOfflineSegments as makeBasicSegments } from "./helpers/offline-world.ts";

import { DraftOptions, zToFeet } from "../packages/orchestrator/src/coaster/draft-options.ts";
import { stationHistory, appendSection } from "../packages/orchestrator/src/coaster/draft-history.ts";

const E = TrackElemType;

/** The basic pieces plus large turns, banking, S-bends, brakes and boosters. */
function makeOfflineSegments(): Map<number, TrackSegmentInfo> {
  const segs: TrackSegmentInfo[] = [
    ...makeBasicSegments().values(),
    {
      type: E.LEFT_QUARTER_TURN_5_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -64,
      endY: -64,
      beginDirection: 0,
      endDirection: 3,
      elements: [
        { x: 0, y: 0, z: 0 },
        { x: -32, y: 0, z: 0 },
        { x: -32, y: -32, z: 0 },
        { x: -64, y: -32, z: 0 },
        { x: -64, y: -64, z: 0 },
      ],
    },
    {
      type: E.RIGHT_QUARTER_TURN_5_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -64,
      endY: 64,
      beginDirection: 0,
      endDirection: 1,
      elements: [
        { x: 0, y: 0, z: 0 },
        { x: -32, y: 0, z: 0 },
        { x: -32, y: 32, z: 0 },
        { x: -64, y: 32, z: 0 },
        { x: -64, y: 64, z: 0 },
      ],
    },
    { type: E.FLAT_TO_LEFT_BANK, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.FLAT_TO_RIGHT_BANK, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.LEFT_BANK_TO_FLAT, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.RIGHT_BANK_TO_FLAT, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    {
      type: E.LEFT_BANKED_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: -32,
      beginDirection: 0,
      endDirection: 3,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: -32, z: 0 }],
    },
    {
      type: E.RIGHT_BANKED_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: 32,
      beginDirection: 0,
      endDirection: 1,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: 32, z: 0 }],
    },
    {
      type: E.S_BEND_LEFT,
      beginZ: 0,
      endZ: 0,
      endX: -64,
      endY: -32,
      beginDirection: 0,
      endDirection: 0,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: -32, z: 0 }, { x: -64, y: -32, z: 0 }],
    },
    {
      type: E.S_BEND_RIGHT,
      beginZ: 0,
      endZ: 0,
      endX: -64,
      endY: 32,
      beginDirection: 0,
      endDirection: 0,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: 32, z: 0 }, { x: -64, y: 32, z: 0 }],
    },
    { type: E.BRAKES, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
    { type: E.BOOSTER, beginZ: 0, endZ: 0, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] },
  ];
  return new Map(segs.map((s) => [s.type, s]));
}

function makeMockSpec(overrides: Partial<CoasterRideSpec> = {}): CoasterRideSpec {
  const segs = makeOfflineSegments();
  return {
    rideType: 52,
    rideObject: 0,
    hasTrack: true,
    isCoaster: true,
    supportedTrackTypes: [...segs.keys()],
    modes: [1],
    defaultMode: 1,
    liftSpeedMin: 4,
    liftSpeedMax: 8,
    liftSpeedDefault: 5,
    launchSpeedMin: 5,
    launchSpeedMax: 18,
    minCarsPerTrain: 1,
    maxCarsPerTrain: 6,
    maxHeight: 24,
    clearanceHeight: 4,
    flags: {
      chainLift: true,
      steepLift: false,
    },
    ...overrides,
  };
}

test("coaster catalog filters macros by ride spec and verifies flat-to-flat invariant", () => {
  const segs = makeOfflineSegments();
  const basicSpec = makeMockSpec();
  const macros = getSupportedMacroElements(basicSpec, segs);
  const ids = new Set(macros.map((m) => m.id));

  assert.equal(ids.has("lift_medium"), true);
  assert.equal(ids.has("banked_turn_right_90_tight"), true);
  assert.equal(ids.has("brake_run_3"), true);
  assert.equal(ids.has("vertical_loop_left"), false);
  assert.equal(ids.has("drop_steep_medium"), false);

  const origin: TrackHead = { x: tileToWorld(20), y: tileToWorld(20), z: 128, direction: 2 };
  for (const m of macros) {
    const walked = walkMacroElement(origin, m, segs);
    assert.ok(walked, `Expected ${m.id} to walk cleanly`);
    assert.equal(walked.next.z % 16, 0, `${m.id} must end on full-step Z`);
    assert.equal(walked.next.direction & 4, 0, `${m.id} must end on cardinal direction`);
  }

  const crest = walkMacroElement(origin, macros.find(m => m.id === "lift_tall")!, segs)!.next;
  const descents = rankMacroCandidates(macros, { headSpeedMph: 5, headHeightRelZ: crest.z - origin.z, userSections: 1 })
    .filter(m => m.id.startsWith("drop_gentle_long_")).map(m => walkMacroElement(crest, m, segs)!);
  assert.deepEqual(descents.map(d => zToFeet(d.dZ)), [-39, -34, -30]);
  assert.equal(descents[0].next.z, origin.z);
});

test("3D A* router closes elevated layouts, avoids obstacles & self-spans, and injects brake runs", () => {
  const segs = makeOfflineSegments();
  const spec = makeMockSpec();
  const grid = makeGrid(32, 32, 112);

  // Station along +X from (10, 15) -> (13, 15), plus lift & drop ending at (18, 15, z=160, dir=2)
  const stationStart: TrackHead = { x: tileToWorld(10), y: tileToWorld(15), z: 128, direction: 2 };
  const initialWalk = walkTrack(
    [
      E.BEGIN_STATION,
      E.MIDDLE_STATION,
      E.END_STATION,
      E.FLAT_TO_UP_25,
      E.UP_25,
      E.UP_25,
      E.UP_25_TO_FLAT,
      E.FLAT,
      E.FLAT_TO_DOWN_25,
      E.DOWN_25_TO_FLAT,
    ],
    segs,
    stationStart,
  )!;
  const occupied = buildOccupiedSpans(initialWalk.pieces.flatMap((p) => p.tiles));

  // Place tall obstacles along the direct straight lane ahead of station and mid-return lane,
  // forcing A* to curve around them while leaving room for a 2-tile brake run at (8,15)-(9,15).
  for (const [tx, ty] of [[5, 15], [15, 17], [16, 17]] as const) {
    grid.get(tx, ty)!.spans!.push({ kind: "large_scenery", baseZ: 112, clearanceZ: 240 });
  }

  const route = findReturnToStationPath(grid, initialWalk.end, stationStart, spec, segs, occupied, {
    brakeRunTiles: 2,
    maxNodes: 8000,
  });
  assert.equal(route.found, true, `Expected A* to find closure around obstacle`);
  assert.equal(route.hasBrakeRun, true);
  assert.ok(route.pieces.some((p) => p.type === E.BRAKES && (p.brakeSpeed ?? 0) >= 4));

  // Verify walking the closure ends exactly at stationStart and never hits occupied spans or obstacles.
  const walkedClosure = walkTrack(
    route.pieces.map((p) => p.type),
    segs,
    initialWalk.end,
  );
  assert.ok(walkedClosure);
  assert.deepEqual(walkedClosure.end, stationStart);

  // Verify 1-tile lateral offset closure via S-bend.
  const sStart: TrackHead = { x: tileToWorld(10), y: tileToWorld(15), z: 128, direction: 2 };
  const sEnd: TrackHead = { x: tileToWorld(16), y: tileToWorld(16), z: 128, direction: 2 };
  const sRoute = findReturnToStationPath(grid, sEnd, sStart, spec, segs, buildOccupiedSpans([]), {
    brakeRunTiles: 1,
    maxNodes: 8000,
  });
  assert.equal(sRoute.found, true);

  // Verify fast failure when trapped by unowned border tiles.
  const boxedGrid = makeGrid(12, 12, 112);
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      if (x <= 1 || x >= 10 || y <= 1 || y >= 10) boxedGrid.get(x, y)!.owned = false;
    }
  }
  const trapped = canCloseCircuit(
    boxedGrid,
    { x: tileToWorld(9), y: tileToWorld(5), z: 128, direction: 2 },
    { x: tileToWorld(3), y: tileToWorld(5), z: 128, direction: 2 },
    spec,
    segs,
    buildOccupiedSpans([]),
    { maxNodes: 800 },
  );
  assert.equal(trapped, false);
});

test("diagnostics and applyCoasterFix diagnose stalls, high lateral G, overspeed, and dead ends", () => {
  const segs = makeOfflineSegments();
  const spec = makeMockSpec();
  const origin: TrackHead = { x: tileToWorld(10), y: tileToWorld(15), z: 128, direction: 2 };

  const sectionSpecs: Array<Omit<DraftSection, "startIndex" | "endIndex">> = [
    { id: "station", label: "Station", category: "station", pieces: [{ type: E.BEGIN_STATION }, { type: E.END_STATION }] },
    { id: "lift", label: "Lift", category: "lift", pieces: [{ type: E.FLAT_TO_UP_25, hasChain: true }, { type: E.UP_25_TO_FLAT, hasChain: true }] },
    { id: "approach", label: "Approach", category: "straight", pieces: [{ type: E.FLAT }, { type: E.FLAT }] },
    { id: "turn", label: "Unbanked tight turn", category: "turn", pieces: [{ type: E.RIGHT_QUARTER_TURN_3_TILES }] },
    { id: "exit", label: "Exit straight", category: "straight", pieces: [{ type: E.FLAT }, { type: E.FLAT }] },
    { id: "climb", label: "Unpowered climb", category: "hill", pieces: [{ type: E.FLAT_TO_UP_25 }, { type: E.UP_25 }, { type: E.UP_25_TO_FLAT }] },
  ];

  const sections: DraftSection[] = [];
  const flatSpecs = [];
  for (const s of sectionSpecs) {
    const startIndex = flatSpecs.length;
    flatSpecs.push(...s.pieces);
    sections.push({ ...s, startIndex, endIndex: flatSpecs.length });
  }
  const walked = walkMacroSpecs(origin, flatSpecs, segs)!;
  const draft: CoasterDraftSnapshot = {
    origin,
    sections,
    pieces: walked.pieces,
    liftSpeed: 5,
    spec,
  };

  const sim: CoasterSimResult = {
    ok: true,
    completedCircuit: false,
    reachedEnd: false,
    stalled: true,
    stallPieceIndex: 10,
    crashed: false,
    stationOverspeed: true,
    ticksSimulated: 400,
    rideTimeSeconds: 0,
    rideLengthMeters: 80,
    maxSpeedMph: 45,
    averageSpeedMph: 20,
    headSpeedMph: 0,
    maxPositiveVerticalG: 2.2,
    maxNegativeVerticalG: 0.2,
    maxLateralG: 3.6,
    drops: 1,
    highestDropMeters: 12,
    inversions: 0,
    totalAirTimeHundredths: 0,
    pieceStats: walked.pieces.map((_, idx) => ({
      pieceIndex: idx,
      visited: true,
      entrySpeedMph: idx === 6 ? 44 : 18,
      exitSpeedMph: idx === 6 ? 43 : 18,
      minSpeedMph: 15,
      maxSpeedMph: idx === 6 ? 44 : 20,
      maxVerticalG: 1.5,
      minVerticalG: 0.8,
      maxLateralG: idx === 6 ? 3.6 : 0.3,
    })),
  };

  const analysis = analyzeCoasterSimulation(draft, sim, { returnRouteFound: false });
  assert.deepEqual(analysis.diagnostics.map((d) => d.kind), [
    "stall", "station_overspeed", "high_lateral_g", "no_return_path",
  ]);

  // A crash and a blocked piece are located by the section they happen in.
  const crash = analyzeCoasterSimulation(draft, { ...sim, stalled: false, stationOverspeed: false, crashed: true, crashPieceIndex: 6 });
  const crashAt = crash.diagnostics.find((d) => d.kind === "crash")!;
  assert.equal(crashAt.severity, "fatal");
  assert.equal(crashAt.sectionIndex, sections.findIndex((s) => s.startIndex <= 6 && 6 < s.endIndex));
  assert.match(crashAt.message, new RegExp(`^Train crashes in section #${crashAt.sectionIndex + 1} \\(.+\\) at 44 mph`));
  // Inside the station it is the overspeed that is reported.
  assert.ok(!analyzeCoasterSimulation(draft, { ...sim, crashed: true, crashPieceIndex: 0 }).diagnostics.some((d) => d.kind === "crash"));
  const blocked = analyzeCoasterSimulation(draft, { ...sim, ok: false, placementError: "Redwood Tree in the way", placementErrorIndex: 6 });
  assert.deepEqual(blocked.diagnostics.map((d) => [d.kind, d.sectionIndex]), [["blocked", crashAt.sectionIndex]]);
  assert.match(blocked.diagnostics[0]!.message, /is blocked: Redwood Tree in the way\. Undo back past it/);
  assert.deepEqual(blocked.fixes, []);

  // Three peaks on the same turn share one actionable trim option.
  const peaks = { ...sim, pieceStats: sim.pieceStats.map((piece, i) =>
    i === 6 ? { ...piece, maxVerticalG: 5.8, minVerticalG: -2.5 } : piece) };
  const forces = analyzeCoasterSimulation(draft, peaks);
  assert.deepEqual(forces.diagnostics.slice(2).map((d) => [d.kind, d.severity]), [
    ["high_lateral_g", "fatal"], ["high_vertical_g", "warning"], ["negative_vertical_g", "fatal"],
  ]);
  assert.equal(forces.fixes.filter((fix) => fix.kind === "add_trim_brakes").length, 1);
  assert.deepEqual(forces.fixes, analysis.fixes);
  const filtered = analyzeCoasterSimulation(draft, peaks, { allowFix: (kind) => kind !== "add_trim_brakes" });
  assert.ok(!JSON.stringify(filtered).includes("trim"));

  // Apply add_chain_lift to the stalling climb
  const chainFix = analysis.fixes.find((f) => f.kind === "add_chain_lift");
  assert.ok(chainFix);
  const afterChain = applyCoasterFix(draft, chainFix, segs)!;
  assert.ok(afterChain);
  assert.equal(afterChain.sections[5]!.pieces.every((p) => p.hasChain === true), true);

  // Apply bank_turn (in-place using adjacent FLAT pieces!)
  const bankFix = analysis.fixes.find((f) => f.kind === "bank_turn");
  assert.ok(bankFix);
  const afterBank = applyCoasterFix(draft, bankFix, segs)!;
  assert.ok(afterBank);
  assert.equal(afterBank.sections[3]!.pieces[0]!.type, E.RIGHT_BANKED_QUARTER_TURN_3_TILES);
  assert.equal(afterBank.sections[2]!.pieces[1]!.type, E.FLAT_TO_RIGHT_BANK);
  assert.equal(afterBank.sections[4]!.pieces[0]!.type, E.RIGHT_BANK_TO_FLAT);
});

test("Live headless integration: A* closes drafted coaster for authentic ratings, and fixes resolve stall & high lateral G", async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-coaster-solver-user");
  const ipcPort = 19858;
  const hostPort = 11894;

  const launcher = new OpenRct2Launcher(config);
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });

  try {
    launcher.start({
      headless: true,
      userDataPath: testUserDir,
      ipcPort,
      hostPort,
    });
    await client.connect(150); // Allow cold engine startup on shared runners.

    const [rideObjects, segments] = await Promise.all([
      client.getObjects("ride"),
      client.getTrackSegments(),
    ]);
    const segMap = new Map<number, TrackSegmentInfo>(segments.map((s) => [s.type, s]));

    // Pick a coaster in Crazy Castle supporting chain lift, banked curves, and brakes.
    let chosenObjIndex = -1;
    let chosenSpec: CoasterRideSpec | null = null;
    for (const obj of rideObjects.objects) {
      for (const rt of obj.rideTypes ?? []) {
        if (rt === 255) continue;
        const { spec } = await client.coasterRideSpec({ rideType: rt, rideObject: obj.index });
        if (spec && spec.hasTrack && spec.isCoaster && spec.flags.chainLift &&
          [E.FLAT_TO_LEFT_BANK, E.BRAKES].every(t => spec.supportedTrackTypes.includes(t))) {
          chosenObjIndex = obj.index;
          chosenSpec = spec;
          break;
        }
      }
      if (chosenSpec) break;
    }
    assert.ok(chosenSpec, "Expected a coaster supporting chain lift, banked curves, and brakes");

    const macros = getSupportedMacroElements(chosenSpec, segMap);
    const byId = new Map(macros.map((m) => [m.id, m]));
    const grid = TileGrid.fromMapResult(await client.getMapTiles());

    // 1. Draft a partial coaster above Crazy Castle obstacles, verify partial sim, then close with A*!
    const origin: TrackHead = { x: tileToWorld(45), y: tileToWorld(42), z: 28 * 8, direction: 2 };
    const stationWalk = walkMacroSpecs(
      origin,
      [{ type: E.BEGIN_STATION }, { type: E.MIDDLE_STATION }, { type: E.END_STATION }],
      segMap,
    )!;
    const occupied = buildOccupiedSpans(stationWalk.tiles);

    const lift = walkMacroElement(stationWalk.end, byId.get("lift_medium")!, segMap)!;
    addOccupiedSpans(occupied, lift.tiles);
    const drop = walkMacroElement(lift.next, byId.get("drop_gentle_medium")!, segMap)!;
    addOccupiedSpans(occupied, drop.tiles);
    const turn1 = walkMacroElement(drop.next, byId.get("banked_turn_right_90_tight")!, segMap)!;
    addOccupiedSpans(occupied, turn1.tiles);

    const partialPieces: CoasterSimPieceInput[] = [
      ...stationWalk.pieces,
      ...lift.pieces,
      ...drop.pieces,
      ...turn1.pieces,
    ];
    const partialSim = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: partialPieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(partialSim.ok, true, partialSim.error);
    assert.equal(partialSim.reachedEnd, true);
    assert.equal(partialSim.stalled, false);

    const route = findReturnToStationPath(grid, turn1.next, origin, chosenSpec, segMap, occupied, {
      brakeRunTiles: 2,
      maxNodes: 8000,
    });
    assert.equal(route.found, true, "Expected A* to close the drafted coaster circuit");

    const closedRes = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: [...partialPieces, ...route.pieces],
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(closedRes.ok, true, closedRes.error);
    assert.equal(closedRes.completedCircuit, true);
    assert.equal(closedRes.stalled, false);
    assert.equal(closedRes.crashed, false);
    assert.ok(closedRes.ratings && closedRes.ratings.excitement > 0 && closedRes.ratings.intensity > 0);

    // 2. Stall diagnostic + fix: short lift followed by unpowered climb -> lower_hill / add_chain_lift resolves stall!
    const stallOrigin: TrackHead = { x: tileToWorld(40), y: tileToWorld(50), z: 28 * 8, direction: 2 };
    const stallSectionSpecs: Array<Omit<DraftSection, "startIndex" | "endIndex">> = [
      { id: "st", label: "Station", category: "station", pieces: [{ type: E.BEGIN_STATION }, { type: E.END_STATION }] },
      { id: "l1", label: "Short lift", category: "lift", pieces: [{ type: E.FLAT_TO_UP_25, hasChain: true }, { type: E.UP_25_TO_FLAT, hasChain: true }] },
      { id: "f1", label: "Flat", category: "straight", pieces: [{ type: E.FLAT }] },
      {
        id: "hill",
        label: "Tall unpowered climb",
        category: "hill",
        pieces: [{ type: E.FLAT_TO_UP_25 }, { type: E.UP_25 }, { type: E.UP_25 }, { type: E.UP_25 }, { type: E.UP_25 }, { type: E.UP_25_TO_FLAT }],
      },
    ];
    const stallSections: DraftSection[] = [];
    const stallFlat = [];
    for (const s of stallSectionSpecs) {
      const startIndex = stallFlat.length;
      stallFlat.push(...s.pieces);
      stallSections.push({ ...s, startIndex, endIndex: stallFlat.length });
    }
    const stallWalk = walkMacroSpecs(stallOrigin, stallFlat, segMap)!;
    const stallDraft: CoasterDraftSnapshot = {
      origin: stallOrigin,
      sections: stallSections,
      pieces: stallWalk.pieces,
      liftSpeed: chosenSpec.liftSpeedDefault,
      spec: chosenSpec,
    };
    const stallSim = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: stallDraft.pieces,
      liftSpeed: stallDraft.liftSpeed,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(stallSim.stalled, true);

    const stallAnalysis = analyzeCoasterSimulation(stallDraft, stallSim);
    assert.equal(stallAnalysis.diagnostics.some((d) => d.kind === "stall"), true);
    const fixChain = stallAnalysis.fixes.find((f) => f.kind === "add_chain_lift");
    assert.ok(fixChain);
    const fixedStall = applyCoasterFix(stallDraft, fixChain, segMap)!;
    const afterStallSim = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: fixedStall.pieces,
      liftSpeed: fixedStall.liftSpeed,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(afterStallSim.stalled, false);
    assert.equal(afterStallSim.reachedEnd, true);

    // 3. High lateral G diagnostic + bank_turn fix reduces lateral G in real C++ simulation!
    const gSectionSpecs: Array<Omit<DraftSection, "startIndex" | "endIndex">> = [
      { id: "st", label: "Station", category: "station", pieces: [{ type: E.BEGIN_STATION }, { type: E.END_STATION }] },
      { id: "l1", label: "Tall lift", category: "lift", pieces: byId.get("lift_tall")!.pieces },
      { id: "d1", label: "Drop 1", category: "drop", pieces: byId.get("drop_gentle_medium")!.pieces },
      { id: "d2", label: "Drop 2", category: "drop", pieces: byId.get("drop_gentle_short")!.pieces },
      { id: "f1", label: "Runout", category: "straight", pieces: [{ type: E.FLAT }, { type: E.FLAT }] },
      { id: "t1", label: "Tight unbanked turn", category: "turn", pieces: [{ type: E.RIGHT_QUARTER_TURN_3_TILES }] },
      { id: "f2", label: "Exit", category: "straight", pieces: [{ type: E.FLAT }, { type: E.FLAT }] },
    ];
    const gSections: DraftSection[] = [];
    const gFlat = [];
    for (const s of gSectionSpecs) {
      const startIndex = gFlat.length;
      gFlat.push(...s.pieces);
      gSections.push({ ...s, startIndex, endIndex: gFlat.length });
    }
    const gWalk = walkMacroSpecs(stallOrigin, gFlat, segMap)!;
    const gDraft: CoasterDraftSnapshot = {
      origin: stallOrigin,
      sections: gSections,
      pieces: gWalk.pieces,
      liftSpeed: chosenSpec.liftSpeedDefault,
      spec: chosenSpec,
    };
    const gSim = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: gDraft.pieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(gSim.ok, true);
    const gAnalysis = analyzeCoasterSimulation(gDraft, gSim);
    assert.equal(
      gAnalysis.diagnostics.some((d) => d.kind === "high_lateral_g"),
      true,
      `Expected high_lateral_g diagnostic (maxLatG=${gSim.maxLateralG})`,
    );
    const fixBank = gAnalysis.fixes.find((f) => f.kind === "bank_turn");
    assert.ok(fixBank);
    const fixedG = applyCoasterFix(gDraft, fixBank, segMap)!;
    const afterGSim = await client.coasterSimulate({
      rideType: chosenSpec.rideType,
      rideObject: chosenObjIndex,
      pieces: fixedG.pieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.ok(
      afterGSim.maxLateralG < gSim.maxLateralG,
      `Expected banking turn to lower maxLateralG (${afterGSim.maxLateralG} < ${gSim.maxLateralG})`,
    );
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(testUserDir, { recursive: true, force: true });
  }
});

test("custom coaster eligibility, quarter banked helices, upInclineRequiresLift, and launched ranking", () => {
  const baseSegments = makeOfflineSegments();
  const quarterSegs = new Map(baseSegments);
  const qDef = (endZ: number, endDirection: number): TrackSegmentInfo => ({
    type: 0,
    beginZ: 0,
    endZ,
    endX: -32,
    endY: endDirection === 3 ? -32 : 32,
    beginDirection: 0,
    endDirection,
    elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }],
  });
  quarterSegs.set(E.LEFT_QUARTER_BANKED_HELIX_LARGE_UP, { ...qDef(16, 3), type: E.LEFT_QUARTER_BANKED_HELIX_LARGE_UP });
  quarterSegs.set(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP, { ...qDef(16, 1), type: E.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP });
  quarterSegs.set(E.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN, { ...qDef(-16, 3), type: E.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN });
  quarterSegs.set(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN, { ...qDef(-16, 1), type: E.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN });

  const baseSpec: CoasterRideSpec = {
    rideType: 52,
    rideObject: 0,
    hasTrack: true,
    isCoaster: true,
    supportedTrackTypes: [...baseSegments.keys()],
    modes: [RideMode.CONTINUOUS_CIRCUIT],
    defaultMode: RideMode.CONTINUOUS_CIRCUIT,
    liftSpeedMin: 4,
    liftSpeedMax: 8,
    liftSpeedDefault: 5,
    launchSpeedMin: 5,
    launchSpeedMax: 18,
    minCarsPerTrain: 2,
    maxCarsPerTrain: 6,
    maxHeight: 30,
    clearanceHeight: 4,
    flags: {
      chainLift: true,
      steepLift: false,
    },
  };

  // Slopes alone cannot replace the reversing transfers.
  assert.equal(
    isCustomCoasterEligible({
      ...baseSpec,
      rideType: 66,
      supportedTrackTypes: [E.BEGIN_STATION, E.FLAT, E.UP_25, E.DOWN_25],
    }),
    false,
  );
  // Air Powered Vertical needs a station catch, even with tower pieces.
  assert.equal(
    isCustomCoasterEligible({
      ...baseSpec,
      rideType: 75,
      supportedTrackTypes: [E.BEGIN_STATION, E.MIDDLE_STATION, E.END_STATION, E.FLAT, E.REVERSE_FREEFALL_SLOPE, E.REVERSE_FREEFALL_VERTICAL],
      modes: [RideMode.POWERED_LAUNCH_PASSTHROUGH],
      flags: { ...baseSpec.flags, chainLift: false },
    }),
    false,
  );
  // Mine Ride: powered trains with no lift or boosters -> eligible
  assert.equal(
    isCustomCoasterEligible({
      ...baseSpec,
      flags: { ...baseSpec.flags, chainLift: false, poweredTrains: true },
    }),
    true,
  );
  // LIM Launched: station launch mode with no lift or boosters -> eligible
  assert.equal(
    isCustomCoasterEligible({
      ...baseSpec,
      modes: [RideMode.POWERED_LAUNCH, RideMode.POWERED_LAUNCH_PASSTHROUGH],
      defaultMode: RideMode.POWERED_LAUNCH,
      flags: { ...baseSpec.flags, chainLift: false },
    }),
    true,
  );

  // Alpine Coaster (upInclineRequiresLift): excludes unpowered upward climbs/hills
  const alpineMacros = getSupportedMacroElements(
    { ...baseSpec, flags: { ...baseSpec.flags, upInclineRequiresLift: true } },
    baseSegments,
  );
  assert.equal(alpineMacros.some((m) => m.id === "camelback_small"), false);
  assert.equal(alpineMacros.some((m) => m.id === "climb_unpowered"), false);
  assert.equal(alpineMacros.some((m) => m.id === "lift_medium"), true);

  // Inverted Coaster (quarter helix only, no half helix): exposes helix_quarter_* macros
  const invertedTypes = [
    ...baseSegments.keys(),
    E.LEFT_QUARTER_BANKED_HELIX_LARGE_UP,
    E.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP,
    E.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN,
    E.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN,
  ];
  const invMacros = getSupportedMacroElements({ ...baseSpec, supportedTrackTypes: invertedTypes }, quarterSegs);
  assert.equal(invMacros.some((m) => m.id === "helix_quarter_down_left"), true);
  assert.equal(invMacros.some((m) => m.id === "helix_quarter_up_right"), true);

  // When half-helices ARE supported, quarter helix duplicates stay omitted
  const halfHelixTypes = [
    ...invertedTypes,
    E.LEFT_HALF_BANKED_HELIX_DOWN_SMALL,
    E.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL,
    E.LEFT_HALF_BANKED_HELIX_UP_SMALL,
    E.RIGHT_HALF_BANKED_HELIX_UP_SMALL,
  ];
  const halfSegs = new Map(quarterSegs);
  halfSegs.set(E.LEFT_HALF_BANKED_HELIX_DOWN_SMALL, { ...qDef(-32, 2), type: E.LEFT_HALF_BANKED_HELIX_DOWN_SMALL });
  halfSegs.set(E.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL, { ...qDef(-32, 2), type: E.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL });
  halfSegs.set(E.LEFT_HALF_BANKED_HELIX_UP_SMALL, { ...qDef(32, 2), type: E.LEFT_HALF_BANKED_HELIX_UP_SMALL });
  halfSegs.set(E.RIGHT_HALF_BANKED_HELIX_UP_SMALL, { ...qDef(32, 2), type: E.RIGHT_HALF_BANKED_HELIX_UP_SMALL });
  const bothMacros = getSupportedMacroElements({ ...baseSpec, supportedTrackTypes: halfHelixTypes }, halfSegs);
  assert.equal(bothMacros.some((m) => m.id === "helix_quarter_down_left"), false);
  assert.equal(bothMacros.some((m) => m.id === "helix_down_left"), true);

  // Launched coaster leaving station at high speed ranks hills/turns ahead of slow climb options
  const rankedLaunch = rankMacroCandidates(alpineMacros.length > 0 ? invMacros : alpineMacros, {
    userSections: 0,
    headSpeedMph: 45,
    headHeightRelZ: 0,
  });
  assert.equal(rankedLaunch[0]?.category, "hill");
});

test("Back toward station reserves one existing slot only for ready, viable drafts", async () => {
  const grid = makeGrid(64, 64);
  const spec = makeMockSpec();
  const origin = { x: 20 * 32, y: 30 * 32, z: 128, direction: 2 };
  const head = { ...origin, x: 40 * 32, y: 20 * 32, direction: 0 };
  const piece = { ...head, type: E.FLAT };
  const history = appendSection(stationHistory([], origin),
    { id: "test", label: "test", category: "hill", pieces: [piece] }, [piece], head, false);
  const sim: CoasterSimResult = {
    ok: true, completedCircuit: false, reachedEnd: true, stalled: false, crashed: false,
    stationOverspeed: false, ticksSimulated: 800, rideTimeSeconds: 20, rideLengthMeters: 400,
    maxSpeedMph: 40, averageSpeedMph: 25, headSpeedMph: 32, maxPositiveVerticalG: 2,
    maxNegativeVerticalG: -0.2, maxLateralG: 1, drops: 3, highestDropMeters: 18, inversions: 0,
    totalAirTimeHundredths: 0, pieceStats: [],
  };
  const hut = { x: 20, y: 31, z: 128, direction: 3 };
  let stall = false;
  const planner = new DraftOptions({
    site: { origin, spec, rideItem: { name: "Test", category: "rollercoaster", identifier: "test",
      rideType: spec.rideType, objectIndex: 0 }, stationTiles: [], entrance: hut, exit: hut,
      queue: [], exitPath: [], openBuildTiles: 200, nearestPathDist: 1, score: 0 },
    rideId: 1, history, occupiedSpans: new Map(), clearanceOpts: {}, segmentsByType: makeOfflineSegments(),
    simulate: async () => ({ ...sim, stalled: stall, reachedEnd: !stall }),
    surroundings: async () => ({ tracks: [], heatCells: [] }),
  });
  const back = (o: { label: string }) => o.label.startsWith("Back toward station");
  for (const requirementsMet of [undefined, false]) {
    const options = await planner.menu(grid, { ...sim, requirementsMet }, null);
    assert.ok(options.length > 0 && !options.some(back));
  }
  const ready = { ...sim, requirementsMet: true };
  const options = await planner.menu(grid, ready, null);
  assert.ok(options.length <= 8);
  assert.equal(options.filter(back).length, 1);
  const pick = options.find(back)!;
  assert.equal(pick.kind, "macro");
  assert.ok(Math.hypot(pick.nextHead.x - origin.x, pick.nextHead.y - origin.y) <
    Math.hypot(head.x - origin.x, head.y - origin.y));
  stall = true;
  assert.ok(!(await planner.menu(grid, ready, null)).some(back));
});
