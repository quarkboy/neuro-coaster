import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { tileToWorld, type CoasterSimPieceInput, type TrackSegmentInfo } from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { parseTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { walkTrack } from "../packages/orchestrator/src/solver/track-walker.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";

const ELEM = {
  FLAT: 0,
  END_STATION: 1,
  BEGIN_STATION: 2,
  MIDDLE_STATION: 3,
  UP_25: 4,
  FLAT_TO_UP_25: 6,
  UP_25_TO_FLAT: 9,
  DOWN_25: 10,
  FLAT_TO_DOWN_25: 12,
  DOWN_25_TO_FLAT: 15,
  RIGHT_QUARTER_TURN_3_TILES: 43,
} as const;

function buildPieces(
  types: Array<{ type: number; hasChain?: boolean }>,
  segmentsByType: Map<number, TrackSegmentInfo>,
  start: { x: number; y: number; z: number; direction: number },
): CoasterSimPieceInput[] {
  const walked = walkTrack(
    types.map((t) => t.type),
    segmentsByType,
    start,
  );
  assert.ok(walked, "Expected all track segments to walk cleanly");
  return walked.pieces.map((p, i) => ({
    type: types[i]!.type,
    x: p.x,
    y: p.y,
    z: p.z,
    direction: p.direction,
    hasChain: types[i]!.hasChain,
  }));
}

test("Phase 2 neuroCoaster C++ scratch simulator and .td6 export", async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-coaster-sim-user");
  const tmpTd6Dir = fs.mkdtempSync(path.join(os.tmpdir(), "neuro-coaster-td6-"));
  const ipcPort = 19857;
  const hostPort = 11895;

  const launcher = new OpenRct2Launcher(config);
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });

  try {
    launcher.start({
      headless: true,
      userDataPath: testUserDir,
      ipcPort,
      hostPort,
    });
    await client.connect(160);

    // 1. Capabilities + ride spec
    const caps = await client.coasterCapabilities();
    assert.deepEqual(caps, { available: true, version: 1 });

    const research = await client.getResearch();
    const coasterRideObj = research.inventedRides.find((r) => r.rideType !== 255);
    const rideObjects = await client.getObjects("ride");
    // Find a tracked coaster ride object loaded in Crazy Castle (prefer Steel / Junior / Wooden / Corkscrew).
    const specCandidates = [];
    for (const obj of rideObjects.objects) {
      for (const rt of obj.rideTypes ?? []) {
        if (rt === 255) continue;
        const { spec } = await client.coasterRideSpec({ rideType: rt, rideObject: obj.index });
        if (spec && spec.hasTrack && spec.isCoaster && spec.flags.chainLift) {
          specCandidates.push({ obj, spec });
        }
      }
    }
    assert.ok(specCandidates.length > 0, `Expected at least one coaster ride object (research=${research.inventedRides.length}, coasterRideObj=${String(coasterRideObj?.name)})`);
    const chosen = specCandidates.find((c) => c.spec.flags.steepSlopes) ?? specCandidates[0]!;
    const { obj: rideObj, spec } = chosen;

    assert.equal(spec.hasTrack, true);
    assert.equal(spec.isCoaster, true);
    assert.ok(spec.supportedTrackTypes.includes(ELEM.FLAT));
    assert.ok(spec.supportedTrackTypes.includes(ELEM.END_STATION));
    assert.ok(spec.supportedTrackTypes.includes(ELEM.UP_25));
    assert.ok(spec.supportedTrackTypes.includes(ELEM.DOWN_25));
    assert.ok(spec.liftSpeedMax >= spec.liftSpeedMin);
    assert.ok(spec.maxCarsPerTrain >= 1);

    const segments = await client.getTrackSegments();
    const segMap = new Map<number, TrackSegmentInfo>(segments.map((s) => [s.type, s]));

    // Record live park baseline to verify zero live-state mutation after all scratch sims.
    const snapBefore = await client.getSnapshot();
    const ridesBefore = await client.getRides();

    // 2a. Partial track sim: station + lift + drop + flat -> reaches open end cleanly with speed > 15 mph.
    const partialTrack = [
      { type: ELEM.BEGIN_STATION },
      { type: ELEM.MIDDLE_STATION },
      { type: ELEM.END_STATION },
      { type: ELEM.FLAT_TO_UP_25, hasChain: true },
      { type: ELEM.UP_25, hasChain: true },
      { type: ELEM.UP_25, hasChain: true },
      { type: ELEM.UP_25, hasChain: true },
      { type: ELEM.UP_25_TO_FLAT, hasChain: true },
      { type: ELEM.FLAT_TO_DOWN_25 },
      { type: ELEM.DOWN_25 },
      { type: ELEM.DOWN_25 },
      { type: ELEM.DOWN_25_TO_FLAT },
      { type: ELEM.FLAT },
    ];
    const partialPieces = buildPieces(partialTrack, segMap, {
      x: tileToWorld(45),
      y: tileToWorld(50),
      z: 28 * 8,
      direction: 2,
    });
    const partialRes = await client.coasterSimulate({
      rideType: chosen.spec.rideType,
      rideObject: rideObj.index,
      pieces: partialPieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(partialRes.ok, true, partialRes.error);
    assert.equal(partialRes.completedCircuit, false);
    assert.equal(partialRes.requirementsMet, false);
    // Crazy Castle's Corkscrew has drop, speed and G requirements but no length minimum.
    const corkscrew = specCandidates.find(c => c.spec.rideType === 19);
    assert.ok(corkscrew);
    const hill = (count: number) => [
      { type: ELEM.FLAT_TO_UP_25, hasChain: true },
      ...Array.from({ length: count }, () => ({ type: ELEM.UP_25, hasChain: true })),
      { type: ELEM.UP_25_TO_FLAT, hasChain: true },
      { type: ELEM.FLAT_TO_DOWN_25 },
      ...Array.from({ length: count }, () => ({ type: ELEM.DOWN_25 })),
      { type: ELEM.DOWN_25_TO_FLAT }, { type: ELEM.FLAT },
    ];
    for (const ready of [false, true]) {
      const track = [...partialTrack.slice(0, 3), ...hill(9), ...(ready ? hill(2) : [])];
      const run = await client.coasterSimulate({
        rideType: corkscrew.spec.rideType, rideObject: corkscrew.obj.index,
        pieces: buildPieces(track, segMap, { x: tileToWorld(30), y: tileToWorld(40), z: 224, direction: 2 }),
        includeParkTerrain: false, ignoreClearance: true,
      });
      assert.ok(run.reachedEnd, run.error);
      assert.equal(run.requirementsMet, ready, JSON.stringify({ ...run, pieceStats: undefined }));
    }
    // The second, deeper descent must register at the open end, without
    // making the player spend another choice adding a flat.
    const drops = [...partialTrack.slice(0, 3), ...hill(2), ...hill(7)];
    const measure = (track: typeof drops) => client.coasterSimulate({
      rideType: corkscrew.spec.rideType, rideObject: corkscrew.obj.index,
      pieces: buildPieces(track, segMap, { x: tileToWorld(30), y: tileToWorld(40), z: 224, direction: 2 }),
      includeParkTerrain: false, ignoreClearance: true,
    });
    const atBottom = await measure(drops.slice(0, -1));
    const afterFlat = await measure(drops);
    assert.ok(atBottom.reachedEnd && afterFlat.reachedEnd);
    assert.equal(atBottom.highestDropMeters, afterFlat.highestDropMeters);
    assert.ok(atBottom.highestDropMeters >= 9);
    assert.equal(atBottom.requirementsMet, afterFlat.requirementsMet);
    assert.equal(partialRes.reachedEnd, true);
    assert.equal(partialRes.stalled, false);
    assert.equal(partialRes.crashed, false);
    assert.ok(partialRes.headSpeedMph > 15, `Expected headSpeedMph > 15, got ${partialRes.headSpeedMph}`);
    assert.equal(partialRes.pieceStats.length, partialPieces.length);
    assert.ok(partialRes.pieceStats.some((ps) => ps.visited && ps.maxSpeedMph > 15));
    assert.ok(
      partialRes.pieceStats.some(
        (ps) => ps.visited && typeof ps.entryTick === "number" && ps.entryTick >= 0 && typeof ps.exitTick === "number" && ps.exitTick >= ps.entryTick,
      ),
      "Expected tick-exact entryTick/exitTick telemetry on visited coaster pieces",
    );

    // 2b. Unpowered tall hill after a short lift -> stalls cleanly on the hill.
    const stallTrack = [
      { type: ELEM.BEGIN_STATION },
      { type: ELEM.MIDDLE_STATION },
      { type: ELEM.END_STATION },
      { type: ELEM.FLAT_TO_UP_25, hasChain: true },
      { type: ELEM.UP_25_TO_FLAT, hasChain: true },
      { type: ELEM.FLAT },
      { type: ELEM.FLAT_TO_UP_25 },
      { type: ELEM.UP_25 },
      { type: ELEM.UP_25 },
      { type: ELEM.UP_25 },
      { type: ELEM.UP_25 },
      { type: ELEM.UP_25 },
      { type: ELEM.UP_25_TO_FLAT },
    ];
    const stallPieces = buildPieces(stallTrack, segMap, {
      x: tileToWorld(40),
      y: tileToWorld(50),
      z: 28 * 8,
      direction: 2,
    });
    const stallRes = await client.coasterSimulate({
      rideType: chosen.spec.rideType,
      rideObject: rideObj.index,
      pieces: stallPieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(stallRes.ok, true, stallRes.error);
    assert.equal(stallRes.completedCircuit, false);
    assert.equal(stallRes.stalled, true);
    assert.equal(stallRes.reachedEnd, false);
    assert.ok(
      stallRes.stallPieceIndex !== undefined && stallRes.stallPieceIndex >= 6,
      `Expected stall on unpowered hill (>= 6), got ${String(stallRes.stallPieceIndex)}`,
    );

    // 3. Complete closed circuit -> RideFlag::tested + authentic E/I/N ratings.
    // Build a simple rectangular coaster loop with a lift hill, drop, and four 3-tile right turns:
    // +X: 3 station + 1 flat + 4 lift-up + 4 drop-down + 1 flat = 13 tiles? Wait:
    // Let's make sure the loop closes exact X/Y/Z!
    // Each 3-tile right turn shifts +2 tiles forward, +2 tiles right (in direction frame):
    // Side 0 (+X): station(3) + flat(1) + flatToUp25(1) + up25(2) + up25ToFlat(1) + flat(1) + flatToDown25(1) + down25(2) + down25ToFlat(1) = 13 tiles (+X, dZ=0)
    // Turn 1: +2X, +2Y (now facing +Y)
    // Side 1 (+Y): 6 * flat (+6Y)
    // Turn 2: -2X, +2Y (now facing -X)
    // Side 2 (-X): 13 * flat (-13X)
    // Turn 3: -2X, -2Y (now facing -Y)
    // Side 3 (-Y): 6 * flat (-6Y)
    // Turn 4: +2X, -2Y (now facing +X, back at start!)
    // Total dX = 13 + 2 - 2 - 13 - 2 + 2 = 0, dY = 2 + 6 + 2 - 2 - 6 - 2 = 0, dZ = 0!
    const closedTrack = [
      { type: ELEM.BEGIN_STATION },
      { type: ELEM.MIDDLE_STATION },
      { type: ELEM.END_STATION },
      { type: ELEM.FLAT },
      { type: ELEM.FLAT_TO_UP_25, hasChain: true },
      { type: ELEM.UP_25, hasChain: true },
      { type: ELEM.UP_25, hasChain: true },
      { type: ELEM.UP_25_TO_FLAT, hasChain: true },
      { type: ELEM.FLAT },
      { type: ELEM.FLAT_TO_DOWN_25 },
      { type: ELEM.DOWN_25 },
      { type: ELEM.DOWN_25 },
      { type: ELEM.DOWN_25_TO_FLAT },
      { type: ELEM.RIGHT_QUARTER_TURN_3_TILES },
      ...Array.from({ length: 6 }, () => ({ type: ELEM.FLAT })),
      { type: ELEM.RIGHT_QUARTER_TURN_3_TILES },
      ...Array.from({ length: 13 }, () => ({ type: ELEM.FLAT })),
      { type: ELEM.RIGHT_QUARTER_TURN_3_TILES },
      ...Array.from({ length: 6 }, () => ({ type: ELEM.FLAT })),
      { type: ELEM.RIGHT_QUARTER_TURN_3_TILES },
    ];
    const startHead = {
      x: tileToWorld(35),
      y: tileToWorld(40),
      z: 24 * 8,
      direction: 2,
    };
    const closedWalked = walkTrack(
      closedTrack.map((t) => t.type),
      segMap,
      startHead,
    );
    assert.ok(closedWalked);
    assert.deepEqual(closedWalked.end, startHead, "Closed test loop must return exactly to startHead");

    const closedPieces: CoasterSimPieceInput[] = closedWalked.pieces.map((p, i) => ({
      type: closedTrack[i]!.type,
      x: p.x,
      y: p.y,
      z: p.z,
      direction: p.direction,
      hasChain: closedTrack[i]!.hasChain,
    }));

    const closedRes = await client.coasterSimulate({
      rideType: chosen.spec.rideType,
      rideObject: rideObj.index,
      pieces: closedPieces,
      includeParkTerrain: false,
      ignoreClearance: true,
    });
    assert.equal(closedRes.ok, true, closedRes.error);
    assert.equal(closedRes.completedCircuit, true, `closedRes=${JSON.stringify({ ...closedRes, pieceStats: undefined })}`);
    assert.equal(closedRes.stalled, false);
    assert.equal(closedRes.crashed, false);
    assert.ok(closedRes.ratings, "Expected RideRatings tuple on completed circuit");
    assert.ok(closedRes.ratings.excitement > 0, `Expected excitement > 0, got ${closedRes.ratings.excitement}`);
    assert.ok(closedRes.ratings.intensity > 0, `Expected intensity > 0, got ${closedRes.ratings.intensity}`);
    assert.ok(closedRes.ratings.nausea >= 0);
    assert.ok(closedRes.maxSpeedMph > 15, `Expected maxSpeedMph > 15, got ${closedRes.maxSpeedMph}`);
    // This 207m loop used to lose the departure through the platform. Allow
    // tick-level variation between trains but catch a missing station length.
    assert.ok(Math.abs(closedRes.rideLengthMeters - 207) < 2, `Measured ${closedRes.rideLengthMeters}m`);
    assert.ok(closedRes.drops >= 1);

    // 4. Zero live-state mutation invariant
    const snapAfter = await client.getSnapshot();
    const ridesAfter = await client.getRides();
    assert.equal(snapAfter.cash, snapBefore.cash);
    assert.equal(snapAfter.bankLoan, snapBefore.bankLoan);
    assert.equal(snapAfter.rideCount, snapBefore.rideCount);
    assert.deepEqual(ridesAfter, ridesBefore);

    // 5. .td6 export round-trip: place the closed loop on owned tiles in Crazy Castle
    // (no cheats), export it via coasterExportTd6, and parse the .td6 back.
    if (snapBefore.cash < 150000) {
      await client.executeBatch([
        { action: "parksetloan", args: { value: Math.min(snapBefore.maxBankLoan, snapBefore.bankLoan + 150000) } },
      ]);
    }

    const grid = TileGrid.fromMapResult(await client.getMapTiles());
    const relWalked = walkTrack(
      closedTrack.map((t) => t.type),
      segMap,
      { x: 0, y: 0, z: 0, direction: 2 },
    );
    assert.ok(relWalked);
    const relTiles = relWalked.pieces.flatMap((p) => p.tiles);

    let clearOrigin: { tx: number; ty: number; z: number } | undefined;
    for (let ty = 8; ty < grid.height - 8 && !clearOrigin; ty++) {
      for (let tx = 8; tx < grid.width - 8 && !clearOrigin; tx++) {
        let maxObstacleZ = 0;
        let ok = true;
        for (const rt of relTiles) {
          const cell = grid.get(tx + rt.x, ty + rt.y);
          if (!cell || !cell.owned || cell.isParkEntrance) {
            ok = false;
            break;
          }
          if (cell.surfaceZ > maxObstacleZ) maxObstacleZ = cell.surfaceZ;
          for (const sp of grid.spansAt(tx + rt.x, ty + rt.y)) {
            if (sp.clearanceZ > maxObstacleZ) maxObstacleZ = sp.clearanceZ;
          }
        }
        if (ok && maxObstacleZ + 64 < 512) {
          clearOrigin = { tx, ty, z: Math.ceil((maxObstacleZ + 16) / 16) * 16 };
        }
      }
    }
    assert.ok(clearOrigin, "Expected a clear owned coaster footprint in Crazy Castle");

    const createExec = await client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: chosen.spec.rideType,
          rideObject: rideObj.index,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);
    assert.equal(createExec.results[0]?.ok, true, createExec.results[0]?.errorMessage);
    const liveRideId = (createExec.results[0]?.data as { ride?: number } | undefined)?.ride;
    if (typeof liveRideId !== "number") {
      throw new Error("Expected numeric ride id from ridecreate");
    }

    const liveWalked = walkTrack(
      closedTrack.map((t) => t.type),
      segMap,
      { x: tileToWorld(clearOrigin.tx), y: tileToWorld(clearOrigin.ty), z: clearOrigin.z, direction: 2 },
    );
    assert.ok(liveWalked);

    const placeCalls = liveWalked.pieces.map((p, i) => ({
      action: "trackplace" as const,
      args: {
        ride: liveRideId,
        trackType: closedTrack[i]!.type,
        rideType: chosen.spec.rideType,
        x: p.x,
        y: p.y,
        z: p.z,
        direction: p.direction,
        brakeSpeed: 0,
        colour: 0,
        seatRotation: 0,
        trackPlaceFlags: closedTrack[i]!.hasChain ? 1 : 0,
        isFromTrackDesign: true,
      },
    }));
    const placeExec = await client.executeBatch(placeCalls, true);
    assert.equal(
      placeExec.completedCount,
      placeCalls.length,
      `Live trackplace failed: ${placeExec.results.find((r) => !r.ok)?.errorMessage ?? "unknown"}`,
    );

    const td6Path = path.join(tmpTd6Dir, "neuro-test.td6");
    const exportRes = await client.coasterExportTd6({ rideId: liveRideId, filePath: td6Path });
    assert.equal(exportRes.ok, true, exportRes.error);
    assert.equal(fs.existsSync(td6Path), true);

    const parsed = parseTd6(fs.readFileSync(td6Path), "neuro-test", td6Path);
    assert.equal(parsed.rideType, chosen.spec.rideType);
    assert.equal(parsed.trackElements.length, closedTrack.length);
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(testUserDir, { recursive: true, force: true });
    fs.rmSync(tmpTd6Dir, { recursive: true, force: true });
  }
});
