import { CUSTOM_COASTER_QUEUE, queuePenalty } from "../solver/queue-length.ts";
import {
  CLEARANCE_Z,
  TrackElemType,
  dirDelta,
  rotateXY,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type InventedRideInfo,
  type RideTrackPieceInfo,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { advanceHead, walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";
import {
  addOccupiedSpans,
  isTrackFootprintClear,
  withOccupiedSpans,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";
import { headsMatch } from "./draft-history.ts";
import {
  CUSTOM_STATION_TYPES,
  clearStationGround,
  countOpenBuildTiles,
  findHutGround,
  hutClearanceSpans,
  hutPairAt,
  landStepPhase,
  plannedPathTilesToSpans,
  routeStationPaths,
  stationPiecesAt,
  starterFootprint,
  stationRunwayKeys,
  type CustomCoasterStationSite,
} from "./station-sites.ts";

/** The simulator counts ticks at the game's normal speed. */
const TICKS_PER_SECOND = 40;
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

interface DuelingNearMissHit {
  tSeconds: number;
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
    if (ordered.length >= 4 && headsMatch(head, origin)) break;
  }

  return ordered.length >= 4 ? { origin, ordered } : null;
}

/**
 * When the train enters each piece of a simulated track. It ends at the
 * first piece the train did not reach: nothing is known about when, or
 * whether, it gets any further.
 */
export function computePieceTimeline(
  pieces: readonly CoasterSimPieceInput[],
  sim: CoasterSimResult,
): TrackTimedPoint[] {
  const timeline: TrackTimedPoint[] = [];
  for (const [pieceIndex, { x, y, z }] of pieces.entries()) {
    const stat = sim.pieceStats[pieceIndex];
    if (stat?.entryTick === undefined) break;
    timeline.push({ pieceIndex, tSeconds: stat.entryTick / TICKS_PER_SECOND, x, y, z });
  }

  return timeline;
}

/** Every left-handed piece and its right-handed twin, both ways round. */
const MIRROR_MAP = new Map<number, number>(
  Object.entries(TrackElemType).flatMap(([name, type]) => {
    const twin = name.replace(/LEFT|RIGHT/, (side) => side === "LEFT" ? "RIGHT" : "LEFT");
    const other = (TrackElemType as Record<string, number>)[twin];
    return twin === name || other === undefined ? [] : [[type, other] as const];
  }),
);

/** Swaps left and right, for mirrored twin coasters. */
export function mirrorTrackPieceType(type: number): number {
  return MIRROR_MAP.get(type) ?? type;
}

/**
 * Plans a complete closed circuit cloning (`"offset"`) or mirroring (`"mirrored"`)
 * `partnerPieces` starting from `twinStationEnd` and returning to `twinOrigin`.
 */
export function planTwinCoasterTrack(
  grid: TileGrid,
  partnerPieces: readonly CoasterSimPieceInput[],
  twinStationEnd: TrackHead,
  twinOrigin: TrackHead,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  occupiedSpans: OccupiedTrackSpans,
  mode: "mirrored" | "offset",
  clearanceOpts: TrackClearanceOptions = {},
): { pieces: CoasterSimPieceInput[]; tiles: PieceTile[]; next: TrackHead } | null {
  const isStationPiece = (t: number) =>
    t === TrackElemType.BEGIN_STATION || t === TrackElemType.MIDDLE_STATION || t === TrackElemType.END_STATION;
  let firstCircuitIdx = 0;
  while (firstCircuitIdx < partnerPieces.length && isStationPiece(partnerPieces[firstCircuitIdx]!.type)) {
    firstCircuitIdx++;
  }
  const circuit = partnerPieces.slice(firstCircuitIdx);
  if (circuit.length === 0) return null;

  const supported = new Set(spec.supportedTrackTypes);
  const mappedTypes = circuit.map((pc) => (mode === "mirrored" ? mirrorTrackPieceType(pc.type) : pc.type));
  if (mappedTypes.some((t) => !supported.has(t))) return null;

  const walked = walkTrack(mappedTypes, segmentsByType, twinStationEnd);
  if (!walked) return null;
  if (!headsMatch(walked.end, twinOrigin)) return null;

  const spans = withOccupiedSpans(occupiedSpans, []);

  const pieces: CoasterSimPieceInput[] = [];
  const tiles: PieceTile[] = [];
  for (let i = 0; i < walked.pieces.length; i++) {
    const wp = walked.pieces[i]!;
    const src = circuit[i]!;
    const type = mappedTypes[i]!;
    if (src.hasChain) {
      const curved = type === TrackElemType.LEFT_CURVED_LIFT_HILL || type === TrackElemType.RIGHT_CURVED_LIFT_HILL;
      if (curved ? !spec.flags.curvedLift : !spec.flags.chainLift) return null;
      if (type === TrackElemType.UP_60 && !spec.flags.steepLift) return null;
    }
    if (!isTrackFootprintClear(grid, wp.tiles, spans, clearanceOpts)) return null;
    addOccupiedSpans(spans, wp.tiles);
    tiles.push(...wp.tiles);
    pieces.push({
      type,
      x: wp.x,
      y: wp.y,
      z: wp.z,
      direction: wp.direction,
      ...(src.hasChain ? { hasChain: true } : {}),
      ...(src.brakeSpeed && src.brakeSpeed > 0 ? { brakeSpeed: src.brakeSpeed } : {}),
    });
  }

  return { pieces, tiles, next: walked.end };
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
          tSeconds: dp.tSeconds,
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

  const proposals: CustomCoasterStationSite[] = [];

  for (const sideOffset of [1, 3] as const) {
    const sideDir = (dir + sideOffset) & 3;
    const sd = dirDelta(sideDir);
    const ox = px + sd.dx;
    const oy = py + sd.dy;
    const origin: TrackHead = { x: tileToWorld(ox), y: tileToWorld(oy), z, direction: dir };

    const walked = walkTrack(CUSTOM_STATION_TYPES, segmentsByType, origin);
    if (!walked) continue;

    const station = clearStationGround(grid, walked.pieces);
    if (!station || station.maxGroundZ > z) continue;
    const { stationTiles } = station;

    // Require clear 3D runway directly ahead and behind the parallel station
    let aheadClear = 0;
    for (let k = 1; k <= 4; k++) {
      const tx = stationTiles[3]!.x + fwd.dx * k;
      const ty = stationTiles[3]!.y + fwd.dy * k;
      const c = grid.get(tx, ty);
      if (c && !c.isParkEntrance && effectiveGroundZ(c) <= z && grid.isZRangeFree(tx, ty, z, z + CLEARANCE_Z)) {
        aheadClear++;
      }
    }
    let behindClear = 0;
    for (let k = 1; k <= 3; k++) {
      const tx = stationTiles[0]!.x - fwd.dx * k;
      const ty = stationTiles[0]!.y - fwd.dy * k;
      const c = grid.get(tx, ty);
      if (c && !c.isParkEntrance && effectiveGroundZ(c) <= z && grid.isZRangeFree(tx, ty, z, z + CLEARANCE_Z)) {
        behindClear++;
      }
    }
    if (aheadClear < 2 || behindClear < 1) continue;

    // Place entrance and exit huts strictly on the outer side (`sideDir`, away from partner)
    for (const [entIdx, exitIdx] of [
      [0, 3],
      [1, 2],
    ] as const) {
      const ground = findHutGround(grid, stationTiles, dir, {
        entrance: { stationIdx: entIdx, sideOffset },
        exit: { stationIdx: exitIdx, sideOffset },
      });
      if (!ground) continue;
      // The station's height is the partner's, so the ground has to suit it as it is.
      if ([ground.entrance, ground.exit].some((g) => z < g.groundZ || landStepPhase(z) !== landStepPhase(g.surfaceZ))) {
        continue;
      }
      const huts = hutPairAt(grid, ground, z);
      if (!huts) continue;
      const { entrance, exit } = huts;

      const stationPieces = stationPiecesAt(origin, segmentsByType);
      if (!stationPieces) continue;
      const runwayKeys = stationRunwayKeys(stationTiles, origin.direction);
      const paths =
        routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys) ??
        routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys, {
          allowDirectQueueConnection: true,
        });
      if (!paths) continue;

      const reserved = [...hutClearanceSpans(entrance, exit), ...plannedPathTilesToSpans(paths)];
      if (!starterFootprint(grid, origin, spec, segmentsByType, reserved, 4000)) continue;

      proposals.push({
        origin,
        rideItem,
        spec,
        stationTiles,
        entrance,
        exit,
        queue: paths.queue,
        exitPath: paths.exitPath,
        openBuildTiles: countOpenBuildTiles(grid, stationTiles[3]!, dir, z),
        nearestPathDist: grid.getReachablePathTiles().reduce((distance, p) =>
          Math.min(distance, Math.abs(p.x - ox) + Math.abs(p.y - oy)), Infinity),
        score: 100 - queuePenalty(paths.queue.length, CUSTOM_COASTER_QUEUE) - paths.exitPath.length * 3,
      });
      break;
    }
  }

  proposals.sort((a, b) => b.score - a.score);
  return proposals;
}
