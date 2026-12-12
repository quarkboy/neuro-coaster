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
  buildOccupiedSpans,
  isTrackFootprintClear,
  maxTrackHeightZ,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";
import { canCloseCircuit } from "./router.ts";
import {
  CUSTOM_STATION_TYPES,
  clearStationGround,
  findHutGround,
  hutClearanceSpans,
  hutPairAt,
  landStepPhase,
  plannedPathTilesToSpans,
  routeStationPaths,
  stationPiecesAt,
  stationRunwayKeys,
  type CustomCoasterStationSite,
} from "./station-sites.ts";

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
 * using per-piece entry/exit speeds from `coasterSimulate`. It ends at the
 * first piece the train did not reach: nothing is known about when, or
 * whether, it gets any further.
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
    if (!stat?.visited) break;
    const seg = segmentsByType.get(pc.type);
    const elemCount = Math.max(1, seg?.elements.length ?? 1);
    const dzMeters = Math.abs((seg?.endZ ?? 0) - (seg?.beginZ ?? 0)) * 0.15;
    const lengthMeters = elemCount * SEGMENT_BASE_LEN_M + dzMeters;
    const exactSeconds = stat.entryTick !== undefined && stat.entryTick >= 0 ? stat.entryTick / 40 : tSec;

    timeline.push({
      pieceIndex: i,
      tSeconds: exactSeconds,
      x: pc.x,
      y: pc.y,
      z: pc.z,
    });

    const avgMph = (stat.entrySpeedMph + stat.exitSpeedMph) / 2;
    const speedMps = Math.max(2.0, avgMph * MPH_TO_MPS);
    tSec += lengthMeters / speedMps;
  }

  return timeline;
}

const MIRROR_TRACK_PAIR: ReadonlyArray<readonly [number, number]> = [
  [TrackElemType.LEFT_QUARTER_TURN_3_TILES, TrackElemType.RIGHT_QUARTER_TURN_3_TILES],
  [TrackElemType.LEFT_QUARTER_TURN_5_TILES, TrackElemType.RIGHT_QUARTER_TURN_5_TILES],
  [TrackElemType.LEFT_QUARTER_TURN_1_TILE, TrackElemType.RIGHT_QUARTER_TURN_1_TILE],
  [TrackElemType.FLAT_TO_LEFT_BANK, TrackElemType.FLAT_TO_RIGHT_BANK],
  [TrackElemType.LEFT_BANK_TO_FLAT, TrackElemType.RIGHT_BANK_TO_FLAT],
  [TrackElemType.LEFT_BANK, TrackElemType.RIGHT_BANK],
  [TrackElemType.LEFT_BANKED_QUARTER_TURN_3_TILES, TrackElemType.RIGHT_BANKED_QUARTER_TURN_3_TILES],
  [TrackElemType.BANKED_LEFT_QUARTER_TURN_5_TILES, TrackElemType.BANKED_RIGHT_QUARTER_TURN_5_TILES],
  [TrackElemType.S_BEND_LEFT, TrackElemType.S_BEND_RIGHT],
  [TrackElemType.LEFT_TWIST_DOWN_TO_UP, TrackElemType.RIGHT_TWIST_DOWN_TO_UP],
  [TrackElemType.LEFT_TWIST_UP_TO_DOWN, TrackElemType.RIGHT_TWIST_UP_TO_DOWN],
  [TrackElemType.LEFT_BARREL_ROLL_UP_TO_DOWN, TrackElemType.RIGHT_BARREL_ROLL_UP_TO_DOWN],
  [TrackElemType.LEFT_BARREL_ROLL_DOWN_TO_UP, TrackElemType.RIGHT_BARREL_ROLL_DOWN_TO_UP],
  [TrackElemType.LEFT_FLYER_TWIST_UP, TrackElemType.RIGHT_FLYER_TWIST_UP],
  [TrackElemType.LEFT_FLYER_TWIST_DOWN, TrackElemType.RIGHT_FLYER_TWIST_DOWN],
  [TrackElemType.LEFT_ZERO_G_ROLL_UP, TrackElemType.RIGHT_ZERO_G_ROLL_UP],
  [TrackElemType.LEFT_ZERO_G_ROLL_DOWN, TrackElemType.RIGHT_ZERO_G_ROLL_DOWN],
  [TrackElemType.LEFT_CURVED_LIFT_HILL, TrackElemType.RIGHT_CURVED_LIFT_HILL],
  [TrackElemType.LEFT_VERTICAL_LOOP, TrackElemType.RIGHT_VERTICAL_LOOP],
  [TrackElemType.LEFT_CORKSCREW_UP, TrackElemType.RIGHT_CORKSCREW_UP],
  [TrackElemType.LEFT_CORKSCREW_DOWN, TrackElemType.RIGHT_CORKSCREW_DOWN],
  [TrackElemType.LEFT_HALF_BANKED_HELIX_UP_SMALL, TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_SMALL],
  [TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_SMALL, TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL],
  [TrackElemType.LEFT_HALF_BANKED_HELIX_UP_LARGE, TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_LARGE],
  [TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_LARGE, TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_LARGE],
  [TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_UP, TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP],
  [TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN, TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN],
];

const MIRROR_MAP = new Map<number, number>(
  MIRROR_TRACK_PAIR.flatMap(([l, r]) => [
    [l, r],
    [r, l],
  ]),
);

/** Swaps left <-> right `TrackElemType` pieces for symmetrical mirrored twin coasters. */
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
  if (
    walked.end.x !== twinOrigin.x ||
    walked.end.y !== twinOrigin.y ||
    walked.end.z !== twinOrigin.z ||
    (walked.end.direction & 3) !== (twinOrigin.direction & 3)
  ) {
    return null;
  }

  const spans: OccupiedTrackSpans = new Map();
  for (const [k, list] of occupiedSpans) {
    spans.set(k, list.map((s) => ({ ...s })));
  }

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
        ...hutClearanceSpans(entrance, exit),
        ...plannedPathTilesToSpans(paths),
      ]);
      if (!isTrackFootprintClear(grid, starterLiftTiles, stationAndPathSpans, { maxHeightAboveGroundZ })) {
        continue;
      }
      const occTiles: PieceTile[] = [
        ...starterWalk.pieces.flatMap((wp) => wp.tiles),
        ...hutClearanceSpans(entrance, exit),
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
