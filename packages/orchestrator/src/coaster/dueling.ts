import {
  CLEARANCE_Z,
  LAND_STEP_Z,
  TrackElemType,
  dirDelta,
  reverseDir,
  rotateXY,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type InventedRideInfo,
  type RideTrackPieceInfo,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { advanceHead, walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";
import { buildOccupiedSpans, isTrackFootprintClear, maxTrackHeightZ } from "./catalog.ts";
import { canCloseCircuit } from "./router.ts";
import {
  CUSTOM_STATION_TYPES,
  plannedPathTilesToSpans,
  routeStationPaths,
  stationRunwayKeys,
  type CustomCoasterStationSite,
  type StationHutSpec,
} from "./station-sites.ts";

const MAX_HUT_HEIGHT = 64;
const MPH_TO_MPS = 0.44704;
const SEGMENT_BASE_LEN_M = 3.0;
const DUEL_MAX_HORIZ_WORLD = 128; // 4 tiles = 128 world units
const DUEL_MAX_DZ = 48;
const DUEL_MAX_DT_SEC = 1.5;

export interface TrackTimedPoint {
  pieceIndex: number;
  tSeconds: number;
  x: number;
  y: number;
  z: number;
}

export interface DuelingNearMissHit {
  draftPieceIndex: number;
  partnerPieceIndex: number;
  tSeconds: number;
  distTiles: number;
  badge: string;
}

function posKey(x: number, y: number, z: number, dir: number): string {
  return `${x},${y},${z},${dir & 3}`;
}

/**
 * Orders raw live map track pieces belonging to one ride into sequential circuit
 * order starting from its `BEGIN_STATION`.
 */
export function orderRideTrackPieces(
  pieces: readonly RideTrackPieceInfo[],
  segmentsByType: Map<number, TrackSegmentInfo>,
): { origin: TrackHead; ordered: CoasterSimPieceInput[] } | null {
  interface IndexedPiece {
    piece: RideTrackPieceInfo;
    seg: TrackSegmentInfo;
    placeX: number;
    placeY: number;
    placeZ: number;
    entryZ: number;
    dir: number;
  }

  const resolved: IndexedPiece[] = [];
  const byKey = new Map<string, IndexedPiece[]>();
  for (const p of pieces) {
    const seg = segmentsByType.get(p.type);
    if (!seg) continue;
    const dir = p.direction & 3;
    const seq0 = seg.elements[0];
    const off0 = seq0 ? rotateXY(seq0.x, seq0.y, dir) : { x: 0, y: 0 };
    const placeX = p.x - off0.x;
    const placeY = p.y - off0.y;
    const placeZ = p.z - (seq0?.z ?? 0);
    const entryZ = placeZ + seg.beginZ;
    const entry: IndexedPiece = { piece: p, seg, placeX, placeY, placeZ, entryZ, dir };
    resolved.push(entry);

    const k = posKey(placeX, placeY, entryZ, dir);
    const list = byKey.get(k) ?? [];
    list.push(entry);
    byKey.set(k, list);
  }

  const begin = resolved.find((e) => e.piece.type === TrackElemType.BEGIN_STATION);
  if (!begin) return null;

  const origin: TrackHead = { x: begin.placeX, y: begin.placeY, z: begin.entryZ, direction: begin.dir };
  let head: TrackHead = { ...origin };
  const ordered: CoasterSimPieceInput[] = [];
  const used = new Set<RideTrackPieceInfo>();

  for (let iter = 0; iter < pieces.length + 2; iter++) {
    const segLookupKey = posKey(head.x, head.y, head.z, head.direction);
    const candidates = byKey.get(segLookupKey);
    const next = candidates?.find((c) => !used.has(c.piece));
    if (!next) break;

    used.add(next.piece);
    ordered.push({
      type: next.piece.type,
      x: next.placeX,
      y: next.placeY,
      z: next.placeZ,
      direction: next.dir,
      ...(next.piece.hasChain ? { hasChain: true } : {}),
      ...(next.piece.brakeSpeed > 0 ? { brakeSpeed: next.piece.brakeSpeed } : {}),
    });

    const step = advanceHead(head, next.seg);
    head = step.next;
    if (
      head.x === origin.x &&
      head.y === origin.y &&
      head.z === origin.z &&
      (head.direction & 3) === origin.direction &&
      ordered.length >= 4
    ) {
      break;
    }
  }

  return ordered.length >= 4 ? { origin, ordered } : null;
}

/**
 * Builds cumulative `(tSeconds, x, y, z)` waypoints along a simulated track
 * using per-piece entry/exit speeds from `coasterSimulate`.
 */
export function computePieceTimeline(
  pieces: readonly CoasterSimPieceInput[],
  sim: CoasterSimResult,
  segmentsByType: Map<number, TrackSegmentInfo>,
): TrackTimedPoint[] {
  const timeline: TrackTimedPoint[] = [];
  let tSec = 0;

  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i]!;
    const stat = sim.pieceStats[i];
    const seg = segmentsByType.get(pc.type);
    const elemCount = Math.max(1, seg?.elements.length ?? 1);
    const dzMeters = Math.abs((seg?.endZ ?? 0) - (seg?.beginZ ?? 0)) * 0.15;
    const lengthMeters = elemCount * SEGMENT_BASE_LEN_M + dzMeters;

    timeline.push({
      pieceIndex: i,
      tSeconds: tSec,
      x: pc.x,
      y: pc.y,
      z: pc.z,
    });

    const avgMph = stat && stat.visited ? (stat.entrySpeedMph + stat.exitSpeedMph) / 2 : 5;
    const speedMps = Math.max(2.0, avgMph * MPH_TO_MPS);
    tSec += lengthMeters / speedMps;
  }

  return timeline;
}

/**
 * Checks whether newly appended track pieces (`startPieceIndex..end`) pass close
 * in both 3D space and elapsed simulation time to a synchronized partner train.
 */
export function findDuelingNearMisses(
  draftTimeline: readonly TrackTimedPoint[],
  partnerTimeline: readonly TrackTimedPoint[],
  partnerName: string,
  startPieceIndex = 4,
): DuelingNearMissHit | null {
  let best: DuelingNearMissHit | null = null;
  let bestScore = Infinity;

  for (let i = startPieceIndex; i < draftTimeline.length; i++) {
    const dp = draftTimeline[i]!;
    for (const pp of partnerTimeline) {
      if (pp.pieceIndex < 4) continue; // ignore station-to-station pass at t=0
      const dt = Math.abs(dp.tSeconds - pp.tSeconds);
      if (dt > DUEL_MAX_DT_SEC) continue;
      const dz = Math.abs(dp.z - pp.z);
      if (dz > DUEL_MAX_DZ) continue;
      const dist = Math.hypot(dp.x - pp.x, dp.y - pp.y);
      if (dist > DUEL_MAX_HORIZ_WORLD) continue;

      const score = dist + dt * 32;
      if (score < bestScore) {
        bestScore = score;
        const distTiles = Math.max(1, Math.round(dist / 32));
        best = {
          draftPieceIndex: i,
          partnerPieceIndex: pp.pieceIndex,
          tSeconds: dp.tSeconds,
          distTiles,
          badge: `★ Dueling near-miss w/ "${partnerName}" (~${distTiles}t at t=${dp.tSeconds.toFixed(1)}s)`,
        };
      }
    }
  }

  return best;
}

/**
 * Plans parallel adjacent 4-tile custom coaster stations beside `partnerOrigin`
 * for `start_build(category="custom_coaster", sync_with_ride_id=...)` so OpenRCT2's
 * `RIDE_DEPART_SYNCHRONISE_WITH_ADJACENT_STATIONS` triggers cleanly.
 */
export function planSyncedParallelStationSites(
  grid: TileGrid,
  rideItem: InventedRideInfo,
  spec: CoasterRideSpec,
  partnerOrigin: TrackHead,
  segmentsByType: Map<number, TrackSegmentInfo>,
): CustomCoasterStationSite[] {
  const dir = partnerOrigin.direction & 3;
  const fwd = dirDelta(dir);
  const px = worldToTile(partnerOrigin.x);
  const py = worldToTile(partnerOrigin.y);
  const z = partnerOrigin.z;
  const mod = (v: number): number => ((v % LAND_STEP_Z) + LAND_STEP_Z) % LAND_STEP_Z;

  const proposals: CustomCoasterStationSite[] = [];

  for (const sideOffset of [1, 3] as const) {
    const sideDir = (dir + sideOffset) & 3;
    const sd = dirDelta(sideDir);
    const ox = px + sd.dx;
    const oy = py + sd.dy;
    const origin: TrackHead = { x: tileToWorld(ox), y: tileToWorld(oy), z, direction: dir };

    const walked = walkTrack(CUSTOM_STATION_TYPES, segmentsByType, origin);
    if (!walked) continue;

    const stationTiles: TileXY[] = [];
    let stationClear = true;
    for (const wp of walked.pieces) {
      const tx = worldToTile(wp.x);
      const ty = worldToTile(wp.y);
      const cell = grid.get(tx, ty);
      if (!cell || !cell.owned || !grid.isClearForBuilding(tx, ty, true)) {
        stationClear = false;
        break;
      }
      if (effectiveGroundZ(cell) > z) {
        stationClear = false;
        break;
      }
      stationTiles.push({ x: tx, y: ty });
    }
    if (!stationClear || stationTiles.length !== 4) continue;

    // Require clear 3D runway directly ahead and behind the parallel station
    let aheadClear = 0;
    for (let k = 1; k <= 4; k++) {
      const tx = stationTiles[3]!.x + fwd.dx * k;
      const ty = stationTiles[3]!.y + fwd.dy * k;
      const c = grid.get(tx, ty);
      if (c && c.owned && !c.isParkEntrance && effectiveGroundZ(c) <= z && grid.isZRangeFree(tx, ty, z, z + CLEARANCE_Z)) {
        aheadClear++;
      }
    }
    let behindClear = 0;
    for (let k = 1; k <= 3; k++) {
      const tx = stationTiles[0]!.x - fwd.dx * k;
      const ty = stationTiles[0]!.y - fwd.dy * k;
      const c = grid.get(tx, ty);
      if (c && c.owned && !c.isParkEntrance && effectiveGroundZ(c) <= z && grid.isZRangeFree(tx, ty, z, z + CLEARANCE_Z)) {
        behindClear++;
      }
    }
    if (aheadClear < 2 || behindClear < 1) continue;

    // Place entrance and exit huts strictly on the outer side (`sideDir`, away from partner)
    for (const [entIdx, exitIdx] of [
      [1, 2],
      [0, 3],
    ] as const) {
      const entStation = stationTiles[entIdx]!;
      const exitStation = stationTiles[exitIdx]!;
      const entX = entStation.x + sd.dx;
      const entY = entStation.y + sd.dy;
      const exitX = exitStation.x + sd.dx;
      const exitY = exitStation.y + sd.dy;

      const eg = grid.get(entX, entY);
      const xg = grid.get(exitX, exitY);
      if (!eg || !xg || !grid.isClearForBuilding(entX, entY, true) || !grid.isClearForBuilding(exitX, exitY, true)) {
        continue;
      }
      if (z < effectiveGroundZ(eg) || z < effectiveGroundZ(xg)) continue;
      if (z - eg.surfaceZ > MAX_HUT_HEIGHT || z - xg.surfaceZ > MAX_HUT_HEIGHT) continue;
      if (mod(z) !== mod(eg.surfaceZ) || mod(z) !== mod(xg.surfaceZ)) continue;

      const entrance: StationHutSpec = { x: entX, y: entY, z, direction: reverseDir(sideDir) };
      const exit: StationHutSpec = { x: exitX, y: exitY, z, direction: reverseDir(sideDir) };
      if (
        grid.hasWallBetween(entrance.x, entrance.y, reverseDir(entrance.direction)) ||
        grid.hasWallBetween(exit.x, exit.y, reverseDir(exit.direction))
      ) {
        continue;
      }

      const stationPieces: CoasterSimPieceInput[] = walked.pieces.map((wp, i) => ({
        type: CUSTOM_STATION_TYPES[i]!,
        x: wp.x,
        y: wp.y,
        z: wp.z,
        direction: wp.direction,
      }));
      const runwayKeys = stationRunwayKeys(stationTiles, origin.direction);
      const paths =
        routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys) ??
        routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys, {
          allowDirectQueueConnection: true,
        });
      if (!paths) continue;

      // Verify starter lift fits clear of partner/park tracks and can return to station cleanly
      const starterWalk = walkTrack(
        [...CUSTOM_STATION_TYPES, TrackElemType.FLAT_TO_UP_25, TrackElemType.UP_25, TrackElemType.UP_25_TO_FLAT],
        segmentsByType,
        origin,
      );
      if (!starterWalk) continue;
      const maxHeightAboveGroundZ = maxTrackHeightZ(spec);
      const starterLiftTiles = starterWalk.pieces.slice(4).flatMap((wp) => wp.tiles);
      const stationAndPathSpans = buildOccupiedSpans([
        ...starterWalk.pieces.slice(0, 4).flatMap((wp) => wp.tiles),
        { x: entrance.x, y: entrance.y, lowZ: z, highZ: z + 56 },
        { x: exit.x, y: exit.y, lowZ: z, highZ: z + 56 },
        ...plannedPathTilesToSpans(paths),
      ]);
      if (!isTrackFootprintClear(grid, starterLiftTiles, stationAndPathSpans, { maxHeightAboveGroundZ })) {
        continue;
      }
      const occTiles: PieceTile[] = [
        ...starterWalk.pieces.flatMap((wp) => wp.tiles),
        { x: entrance.x, y: entrance.y, lowZ: z, highZ: z + 56 },
        { x: exit.x, y: exit.y, lowZ: z, highZ: z + 56 },
        ...plannedPathTilesToSpans(paths),
      ];
      if (
        !canCloseCircuit(grid, starterWalk.end, origin, spec, segmentsByType, buildOccupiedSpans(occTiles), {
          maxNodes: 4000,
          allowChainClimb: true,
          maxHeightAboveGroundZ,
        })
      ) {
        continue;
      }

      proposals.push({
        origin,
        rideItem,
        spec,
        stationTiles,
        entrance,
        exit,
        queue: paths.queue,
        exitPath: paths.exitPath,
        openBuildTiles: aheadClear * 20,
        nearestPathDist: paths.queue.length,
        score: 100 - (paths.queue.length + paths.exitPath.length) * 3,
      });
      break;
    }
  }

  proposals.sort((a, b) => b.score - a.score);
  return proposals;
}
