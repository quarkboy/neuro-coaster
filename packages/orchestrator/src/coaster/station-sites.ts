import { specialLayouts, usesSpecialLayout } from "./special-layouts.ts";
import {
  CLEARANCE_Z,
  LAND_STEP_Z,
  MAX_HUT_HEIGHT_Z,
  RIDE_ENTRANCE_HEIGHT_Z,
  TrackElemType,
  dirDelta,
  manhattan,
  reverseDir,
  tileKey,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type InventedRideInfo,
  type TileSummary,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import {
  addOccupiedSpans,
  buildOccupiedSpans,
  getSupportedMacroElements,
  isTrackFootprintClear,
  maxTrackHeightZ,
  walkMacroElement,
} from "./catalog.ts";
import { tunnelCandidates, tunnelDescription, type StationTunnel } from "./tunnels.ts";
import { canCloseCircuit, findReturnToStationPath } from "./router.ts";
import { CUSTOM_COASTER_QUEUE, queuePenalty } from "../solver/queue-length.ts";
import { findQueue, findPath, pathToSimulatedSteps, type PlannedPathTile, type ZInterval } from "../solver/pathfinder.ts";
import { hutDoorstep } from "../solver/track-steps.ts";
import { walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";

const E = TrackElemType;

/** Default custom coaster station sequence (4 flat tiles). */
export const CUSTOM_STATION_TYPES: readonly number[] = [
  E.BEGIN_STATION,
  E.MIDDLE_STATION,
  E.MIDDLE_STATION,
  E.END_STATION,
];

// OpenRCT2 kMaxRideEntranceOrExitHeight is an absolute coordinate.
const MAX_HUT_BASE_Z = 244 * 8;
const STATION_Z_OFFSETS = [0, 16, 32] as const;
const MIN_CORRIDOR_CLEAR_TILES = 35;
const MIN_SITE_SPACING = 6;

export interface StationHutSpec {
  x: number;
  y: number;
  z: number;
  /** Direction pointing from the hut INTO the station (`rideentranceexitplace.direction`). */
  direction: number;
}

export interface CustomCoasterStationSite {
  /** World origin (`BEGIN_STATION`) and heading direction (0..3). */
  origin: TrackHead;
  rideItem: InventedRideInfo;
  spec: CoasterRideSpec;
  stationTiles: TileXY[];
  entrance: StationHutSpec;
  exit: StationHutSpec;
  queue: PlannedPathTile[];
  exitPath: PlannedPathTile[];
  tunnel?: StationTunnel;
  openBuildTiles: number;
  nearestPathDist: number;
  score: number;
}

/** Where one hut stands beside a station: next to which station tile, and on which side. */
export interface HutOffset {
  stationIdx: number;
  /** Quarter turns from the station's direction: 1 is its right, 3 its left. */
  sideOffset: 1 | 3;
}

/** One arrangement of the entrance and exit huts beside a station. */
export interface HutLayout {
  entrance: HutOffset;
  exit: HutOffset;
}

const HUT_LAYOUT_CANDIDATES: readonly HutLayout[] = [
  // Keep the two doorsteps apart so the queue cannot join the exit immediately.
  { entrance: { stationIdx: 0, sideOffset: 3 }, exit: { stationIdx: 3, sideOffset: 3 } },
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 3 } },
  // Both on right side of station
  { entrance: { stationIdx: 0, sideOffset: 1 }, exit: { stationIdx: 3, sideOffset: 1 } },
  { entrance: { stationIdx: 1, sideOffset: 1 }, exit: { stationIdx: 2, sideOffset: 1 } },
  // Split sides
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 1 } },
  { entrance: { stationIdx: 1, sideOffset: 1 }, exit: { stationIdx: 2, sideOffset: 3 } },
];

/** A tile a hut could stand on, and the ground there. */
interface HutSpot {
  x: number;
  y: number;
  /** Direction from the station out to this tile. */
  sideDir: number;
  surfaceZ: number;
  /** Surface or water level, whichever is higher. */
  groundZ: number;
}

/** The two tiles a hut layout would use. */
export interface HutGround {
  entrance: HutSpot;
  exit: HutSpot;
}

/** Unlike a ground-level building, a station can stand on supports over water.
 * Ownership and obstacles apply before we choose a common deck height. */
export function stationCell(tile: TileSummary | undefined): tile is TileSummary {
  return !!tile?.owned && !tile.isParkEntrance && !tile.hasTrack && !tile.hasPath &&
    !tile.hasScenery && !tile.hasEntrance;
}

export function trackDeckFits(grid: TileGrid, t: TileXY, z: number, spec?: CoasterRideSpec) {
  const cell = grid.get(t.x, t.y);
  return stationCell(cell) && z >= effectiveGroundZ(cell) &&
    (!spec || z + CLEARANCE_Z - cell.surfaceZ <= maxTrackHeightZ(spec)) &&
    grid.isZRangeFree(t.x, t.y, z, z + Math.max(CLEARANCE_Z, spec?.clearanceHeight ?? 0));
}

function hutDeckFits(grid: TileGrid, t: TileXY, z: number) {
  const cell = grid.get(t.x, t.y);
  return stationCell(cell) && z >= effectiveGroundZ(cell) && z <= MAX_HUT_BASE_Z &&
    z - Math.max(cell.surfaceZ, cell.waterHeight) <= MAX_HUT_HEIGHT_Z &&
    grid.isZRangeFree(t.x, t.y, z, z + RIDE_ENTRANCE_HEIGHT_Z);
}

/**
 * The tiles a walked station covers once moved by `offset` tiles, with the
 * highest ground under them. Null unless every one is owned and clear.
 */
export function clearStationGround(
  grid: TileGrid,
  pieces: ReadonlyArray<{ x: number; y: number }>,
  offset: TileXY = { x: 0, y: 0 },
): { stationTiles: TileXY[]; maxGroundZ: number } | null {
  const stationTiles: TileXY[] = [];
  let maxGroundZ = -Infinity;
  for (const piece of pieces) {
    const x = offset.x + worldToTile(piece.x);
    const y = offset.y + worldToTile(piece.y);
    const tile = grid.get(x, y);
    if (!stationCell(tile)) return null;
    stationTiles.push({ x, y });
    maxGroundZ = Math.max(maxGroundZ, effectiveGroundZ(tile));
  }
  return stationTiles.length === CUSTOM_STATION_TYPES.length ? { stationTiles, maxGroundZ } : null;
}

/** Where a height sits within one land step. The game only puts a hut on ground at the same phase as the station. */
export function landStepPhase(z: number): number {
  return ((z % LAND_STEP_Z) + LAND_STEP_Z) % LAND_STEP_Z;
}

/**
 * The tiles `layout` would put its huts on beside a station, or null when
 * the two coincide or either cannot be built on.
 */
export function findHutGround(
  grid: TileGrid,
  stationTiles: readonly TileXY[],
  stationDir: number,
  layout: HutLayout,
): HutGround | null {
  const spot = (offset: HutOffset): HutSpot | null => {
    const sideDir = (stationDir + offset.sideOffset) & 3;
    const d = dirDelta(sideDir);
    const x = stationTiles[offset.stationIdx]!.x + d.dx;
    const y = stationTiles[offset.stationIdx]!.y + d.dy;
    const tile = grid.get(x, y);
    if (!stationCell(tile)) return null;
    return { x, y, sideDir, surfaceZ: tile.surfaceZ, groundZ: effectiveGroundZ(tile) };
  };
  const entrance = spot(layout.entrance);
  const exit = spot(layout.exit);
  if (!entrance || !exit || (entrance.x === exit.x && entrance.y === exit.y)) return null;
  return { entrance, exit };
}

/** The lowest height a station can have so that it clears `stationGroundZ` and both huts sit on their ground. */
export function lowestHutStationZ(stationGroundZ: number, ground: HutGround): number {
  const required = Math.max(stationGroundZ, ground.entrance.groundZ, ground.exit.groundZ);
  const z = Math.ceil(required / 8) * 8;
  return landStepPhase(z) === landStepPhase(ground.entrance.surfaceZ) ? z : z + 8;
}

/**
 * The two huts for a station at height `z`, or null when a hut would stand
 * too tall above its ground or a wall blocks its doorway.
 */
export function hutPairAt(
  grid: TileGrid,
  ground: HutGround,
  z: number,
): { entrance: StationHutSpec; exit: StationHutSpec } | null {
  const hut = (spot: HutSpot): StationHutSpec | null => {
    if (!hutDeckFits(grid, spot, z)) return null;
    if (grid.hasWallBetween(spot.x, spot.y, spot.sideDir)) return null;
    return { x: spot.x, y: spot.y, z, direction: reverseDir(spot.sideDir) };
  };
  const entrance = hut(ground.entrance);
  const exit = hut(ground.exit);
  return entrance && exit ? { entrance, exit } : null;
}

function buildTrackZMapFromPieces(
  pieces: readonly CoasterSimPieceInput[],
  segmentsByType: Map<number, TrackSegmentInfo>,
  origin: TrackHead,
): Map<string, ZInterval[]> {
  const map = new Map<string, ZInterval[]>();
  const walked = walkTrack(
    pieces.map((p) => p.type),
    segmentsByType,
    origin,
  );
  if (!walked) return map;
  for (const wp of walked.pieces) {
    for (const t of wp.tiles) {
      const k = tileKey(t.x, t.y);
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push({ lowZ: t.lowZ, highZ: t.highZ });
    }
  }
  return map;
}

/**
 * Routes (or re-routes) station exit and queue paths against a given track layout
 * and tile grid. Used both during site selection and right before finishing a draft
 * so any newly added coaster track is bridged/cleared properly.
 */
/** Tiles immediately ahead and behind a station that must stay clear of surface queue/exit paths. */
export function stationRunwayKeys(stationTiles: readonly TileXY[], direction: number): Set<string> {
  const fwd = dirDelta(direction);
  const first = stationTiles[0]!;
  const last = stationTiles[stationTiles.length - 1]!;
  const keys = new Set<string>();
  for (let k = 1; k <= 3; k++) {
    keys.add(tileKey(last.x + fwd.dx * k, last.y + fwd.dy * k));
  }
  for (let k = 1; k <= 2; k++) {
    keys.add(tileKey(first.x - fwd.dx * k, first.y - fwd.dy * k));
  }
  return keys;
}

/** The space the given huts take up, as spans drafted track has to stay out of. */
export function hutClearanceSpans(...huts: StationHutSpec[]): PieceTile[] {
  return huts.map((h) => ({ x: h.x, y: h.y, lowZ: h.z, highZ: h.z + RIDE_ENTRANCE_HEIGHT_Z }));
}

/** Converts planned queue/exit path tiles into 3D vertical clearance spans for track routing. */
export function plannedPathTilesToSpans(paths: {
  queue: readonly PlannedPathTile[];
  exitPath: readonly PlannedPathTile[];
}): PieceTile[] {
  const spans: PieceTile[] = [];
  for (const pt of [...paths.queue, ...paths.exitPath]) {
    spans.push({
      x: pt.x,
      y: pt.y,
      lowZ: pt.baseZ,
      highZ: pt.baseZ + (pt.slopeType === 1 ? CLEARANCE_Z + LAND_STEP_Z : CLEARANCE_Z),
    });
  }
  return spans;
}

export function routeStationPaths(
  grid: TileGrid,
  origin: TrackHead,
  pieces: readonly CoasterSimPieceInput[],
  segmentsByType: Map<number, TrackSegmentInfo>,
  entrance: StationHutSpec,
  exit: StationHutSpec,
  extraBlockedTiles?: Iterable<string>,
  opts?: { allowDirectQueueConnection?: boolean; queueTarget?: number },
): { exitPath: PlannedPathTile[]; queue: PlannedPathTile[] } | null {
  const hutKeys = [tileKey(entrance.x, entrance.y), tileKey(exit.x, exit.y)];
  const extra = extraBlockedTiles ? [...extraBlockedTiles] : [];
  const qStart = hutDoorstep(entrance);
  const eStart = hutDoorstep(exit);
  const trackZ = buildTrackZMapFromPieces(pieces, segmentsByType, origin);

  const exitPath = findPath(grid, eStart, [], {
    isQueue: false,
    connectToAnyExistingPath: true,
    blockedTiles: new Set([...hutKeys, ...extra, tileKey(qStart.x, qStart.y)]),
    blockedZIntervals: trackZ,
    maxIterations: 4000,
  });
  if (!exitPath) return null;

  const queue = findQueue(grid.withSimulatedPaths(pathToSimulatedSteps(exitPath)), qStart, opts?.queueTarget ?? CUSTOM_COASTER_QUEUE, {
    blockedTiles: new Set([...hutKeys, ...extra]),
    blockedZIntervals: trackZ,
    allowDirectQueueConnection: opts?.allowDirectQueueConnection,
    maxIterations: 4000,
  });
  if (!queue) return null;

  return { exitPath, queue };
}

/**
 * True while a planned station and its two huts can still be placed where they
 * were planned: every tile owned and free of paths, track and entrances, the
 * ground no higher than the station, and no wall across either hut doorway.
 */
export function stationStillFits(
  grid: TileGrid,
  station: { spec?: CoasterRideSpec; stationTiles: readonly TileXY[]; origin: TrackHead; entrance: StationHutSpec; exit: StationHutSpec },
): boolean {
  const z = station.origin.z;
  if (!station.stationTiles.every(t => trackDeckFits(grid, t, z, station.spec))) return false;
  for (const hut of [station.entrance, station.exit]) {
    if (hut.z !== z || !hutDeckFits(grid, hut, z)) return false;
    if (grid.hasWallBetween(hut.x, hut.y, reverseDir(hut.direction))) return false;
  }
  return true;
}

/** The 4-tile station of `origin` as simulator pieces. */
export function stationPiecesAt(
  origin: TrackHead,
  segmentsByType: Map<number, TrackSegmentInfo>,
): CoasterSimPieceInput[] | null {
  const walked = walkTrack(CUSTOM_STATION_TYPES, segmentsByType, origin);
  if (!walked) return null;
  return walked.pieces.map((wp, i) => ({
    type: CUSTOM_STATION_TYPES[i]!,
    x: wp.x,
    y: wp.y,
    z: wp.z,
    direction: wp.direction,
  }));
}

export function stationStarters(spec: CoasterRideSpec, segments: Map<number, TrackSegmentInfo>) {
  return usesSpecialLayout(spec)
    ? specialLayouts(spec)
    : getSupportedMacroElements(spec, segments).filter(m =>
        spec.flags.chainLift || spec.flags.curvedLift
          ? m.category === "lift"
          : m.id === "booster_3" || m.id === "straight_2");
}

/** Reserve a viable first climb and return route, or an entire special layout. */
export function starterFootprint(
  grid: TileGrid,
  origin: TrackHead,
  spec: CoasterRideSpec,
  segments: Map<number, TrackSegmentInfo>,
  reserved: PieceTile[],
  maxNodes: number,
): PieceTile[] | null {
  const special = usesSpecialLayout(spec);
  const starters = stationStarters(spec, segments);
  const maxHeightAboveGroundZ = maxTrackHeightZ(spec);
  for (const starter of starters) {
    const walk = walkTrack([...CUSTOM_STATION_TYPES, ...starter.pieces.map(p => p.type)], segments, origin);
    if (!walk) continue;
    const station = walk.pieces.slice(0, CUSTOM_STATION_TYPES.length).flatMap((p) => p.tiles);
    const climb = walk.pieces.slice(CUSTOM_STATION_TYPES.length).flatMap((p) => p.tiles);
    const spans = buildOccupiedSpans([...station, ...reserved]);
    if (!isTrackFootprintClear(grid, climb, spans, { maxHeightAboveGroundZ, clearanceHeight: spec.clearanceHeight })) continue;
    if (special) return climb;
    addOccupiedSpans(spans, climb);
    const route = findReturnToStationPath(grid, walk.end, origin, spec, segments, spans, {
      maxNodes, allowChainClimb: true, maxHeightAboveGroundZ,
    });
    if (route.found) return [...climb, ...route.tiles];
  }
  return null;
}

/** Verify both draft choices with the same clearance and return budget as the builder. */
function stationTunnel(
  grid: TileGrid, origin: TrackHead, spec: CoasterRideSpec, segments: Map<number, TrackSegmentInfo>,
  reserved: PieceTile[],
): StationTunnel | undefined {
  const station = walkTrack(CUSTOM_STATION_TYPES, segments, origin);
  if (!station || usesSpecialLayout(spec)) return;
  const palette = getSupportedMacroElements(spec, segments);
  const opts = { clearanceHeight: spec.clearanceHeight, maxHeightAboveGroundZ: maxTrackHeightZ(spec) };
  const base = [...station.pieces.flatMap(p => p.tiles), ...reserved];
  const starts = spec.flags.chainLift || spec.flags.curvedLift
    ? palette.filter(m => m.category === "lift" && m.pieces.length <= 6)
    : palette.filter(m => m.id === "booster_3" || m.id === "straight_2");
  for (const starter of starts) {
    const first = walkMacroElement(station.end, starter, segments);
    if (!first || !isTrackFootprintClear(grid, first.tiles, buildOccupiedSpans(base), { ...opts, surfaceOnly: true })) continue;
    const occupied = buildOccupiedSpans([...base, ...first.tiles]);
    const routes = tunnelCandidates(grid, first.next, false, palette, segments, occupied, opts);
    const limits = { maxNodes: 2500, allowChainClimb: true, maxHeightAboveGroundZ: opts.maxHeightAboveGroundZ };
    for (const route of routes) {
      const info = tunnelDescription(grid, route.tiles, false);
      if (!info?.exits || info.endsInside) continue;
      if (!canCloseCircuit(grid, first.next, origin, spec, segments, occupied, limits)) break;
      const footprint = [...first.tiles, ...route.tiles];
      if (!canCloseCircuit(grid, route.next, origin, spec, segments, buildOccupiedSpans([...base, ...footprint]), limits)) continue;
      return {
        starterId: starter.id, starterLabel: starter.label,
        crossingId: route.macro.id, crossingLabel: route.macro.label,
        coveredTiles: info.length, crossing: info.crossing, footprint,
      };
    }
  }
}

/** Cheap shortlist only. A high tile does not establish a usable portal. */
function ridgeAhead(grid: TileGrid, end: TileXY, dir: number, z: number): number {
  const f = dirDelta(dir);
  const side = dirDelta((dir + 1) & 3);
  let score = 0;
  for (let i = 5; i <= 17; i++) {
    for (const offset of [0, -3, 3, -6, 6]) {
      const t = grid.get(end.x + i * f.dx + offset * side.dx, end.y + i * f.dy + offset * side.dy);
      if (!t || !grid.permits(t, z, z + CLEARANCE_Z) || t.surfaceZ < z + CLEARANCE_Z) continue;
      score += offset === 0 ? 3 : 1;
      if (t.waterHeight > t.surfaceZ || t.hasPath || t.hasTrack) score++;
    }
  }
  return score;
}

/**
 * Plans the same station at the same place on a newer grid: the station and
 * huts stay exactly where they were proposed, and the queue and exit path are
 * routed again. Null when the site can no longer take the station, connect to
 * the path network, or leave room to close a circuit.
 */
export function replanCustomCoasterStationSite(
  grid: TileGrid,
  site: CustomCoasterStationSite,
  segmentsByType: Map<number, TrackSegmentInfo>,
): CustomCoasterStationSite | null {
  if (!stationStillFits(grid, site)) return null;
  const stationPieces = stationPiecesAt(site.origin, segmentsByType);
  if (!stationPieces) return null;

  const { origin, entrance, exit } = site;
  const runwayKeys = stationRunwayKeys(site.stationTiles, origin.direction);
  const paths =
    routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys) ??
    // A site proposed with its entrance opening straight onto a path may keep doing so.
    (site.queue.length === 0
      ? routeStationPaths(grid, origin, stationPieces, segmentsByType, entrance, exit, runwayKeys, {
          allowDirectQueueConnection: true,
        })
      : null);
  if (!paths) return null;

  const reserved = [...hutClearanceSpans(entrance, exit), ...plannedPathTilesToSpans(paths)];
  if (!starterFootprint(grid, origin, site.spec, segmentsByType, reserved, 4000)) return null;

  const tunnel = site.tunnel && stationTunnel(grid, origin, site.spec, segmentsByType, reserved);
  return { ...site, queue: paths.queue, exitPath: paths.exitPath, tunnel };
}

function hasClearParallelFlank(
  grid: TileGrid,
  stationTiles: readonly TileXY[],
  originZ: number,
  hutSideDir: number,
): boolean {
  const oppDelta = dirDelta(reverseDir(hutSideDir));
  for (const st of stationTiles) {
    const px = st.x + oppDelta.dx;
    const py = st.y + oppDelta.dy;
    const cell = grid.get(px, py);
    if (!cell || !trackDeckFits(grid, cell, originZ)) {
      return false;
    }
  }
  for (const [entIdx, exitIdx] of [
    [1, 2],
    [0, 3],
  ] as const) {
    const eSt = stationTiles[entIdx]!;
    const xSt = stationTiles[exitIdx]!;
    const ex = eSt.x + oppDelta.dx * 2;
    const ey = eSt.y + oppDelta.dy * 2;
    const xx = xSt.x + oppDelta.dx * 2;
    const xy = xSt.y + oppDelta.dy * 2;
    const ec = grid.get(ex, ey);
    const xc = grid.get(xx, xy);
    if (
      ec &&
      xc &&
      hutDeckFits(grid, ec, originZ) && hutDeckFits(grid, xc, originZ)
    ) {
      return true;
    }
  }
  return false;
}

function countCorridorClearTiles(
  grid: TileGrid,
  stationStartTile: TileXY,
  stationExitTile: TileXY,
  dir: number,
  stationZ: number,
): { corridorTiles: number; aheadClear: number; behindClear: number } {
  const fwd = dirDelta(dir);
  const cx = stationExitTile.x + fwd.dx * 6;
  const cy = stationExitTile.y + fwd.dy * 6;

  let aheadClear = 0;
  for (let i = 1; i <= 6; i++) {
    const tx = stationExitTile.x + fwd.dx * i;
    const ty = stationExitTile.y + fwd.dy * i;
    const t = grid.get(tx, ty);
    if (
      t &&
      grid.permits(t, stationZ, stationZ + 48) &&
      !t.isParkEntrance &&
      !t.hasPath &&
      !t.hasEntrance &&
      !t.hasTrack &&
      !t.hasScenery &&
      effectiveGroundZ(t) <= stationZ &&
      grid.isZRangeFree(tx, ty, stationZ, stationZ + 48)
    ) {
      aheadClear++;
    } else {
      break;
    }
  }

  let behindClear = 0;
  for (let i = 1; i <= 4; i++) {
    const bx = stationStartTile.x - fwd.dx * i;
    const by = stationStartTile.y - fwd.dy * i;
    const t = grid.get(bx, by);
    if (
      t &&
      grid.permits(t, stationZ, stationZ + 48) &&
      !t.isParkEntrance &&
      !t.hasPath &&
      !t.hasEntrance &&
      !t.hasTrack &&
      !t.hasScenery &&
      effectiveGroundZ(t) <= stationZ &&
      grid.isZRangeFree(bx, by, stationZ, stationZ + 48)
    ) {
      behindClear++;
    } else {
      break;
    }
  }

  let corridorTiles = 0;
  for (let dy = -8; dy <= 8; dy++) {
    for (let dx = -8; dx <= 8; dx++) {
      const tx = cx + dx;
      const ty = cy + dy;
      const t = grid.get(tx, ty);
      if (!t || (!t.owned && !t.hasRights) || t.isParkEntrance) continue;
      if (!t.hasPath && !t.hasTrack && !t.hasEntrance && !t.hasScenery && effectiveGroundZ(t) <= stationZ + 32) {
        corridorTiles++;
      }
    }
  }

  return { corridorTiles, aheadClear, behindClear };
}

/**
 * Finds verified 4-tile straight station sites with connected entrance/exit paths
 * and sufficient open room ahead to draft and close a custom roller coaster.
 */
export function planCustomCoasterStationSites(
  grid: TileGrid,
  rideItem: InventedRideInfo,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  opts: { maxSites?: number; preferTunnels?: boolean } = {},
): CustomCoasterStationSite[] {
  const maxSites = opts.maxSites ?? 5;
  const reachablePaths = grid.getReachablePathTiles();
  if (reachablePaths.length === 0) return [];


  // Walk relative station offsets once per cardinal direction
  const stationLayouts = [0, 1, 2, 3].map((dir) =>
    walkTrack(CUSTOM_STATION_TYPES, segmentsByType, { x: 0, y: 0, z: 0, direction: dir }),
  );

  // Gather candidate origin tiles within reasonable distance of reachable paths
  const bounds = grid.getOwnedBounds();
  if (!bounds) return [];

  // Stage 1: fast geometric scan across owned tiles within reach of existing paths (no A* yet).
  interface GeomCandidate {
    origin: TrackHead;
    stationTiles: TileXY[];
    hutOptions: Array<{ entrance: StationHutSpec; exit: StationHutSpec }>;
    corridorTiles: number;
    nearestPathDist: number;
    preScore: number;
    ridge: number;
  }

  const geomCandidates: GeomCandidate[] = [];

  for (let y = bounds.minY; y <= bounds.maxY; y += 2) {
    for (let x = bounds.minX; x <= bounds.maxX; x += 2) {
      const anchor = grid.get(x, y);
      if (!stationCell(anchor)) continue;

      let nearestPathDist = Infinity;
      for (const pt of reachablePaths) {
        const d = manhattan({ x, y }, pt);
        if (d < nearestPathDist) nearestPathDist = d;
      }
      if (nearestPathDist < 1 || nearestPathDist > 16) continue;

      for (let dir = 0; dir < 4; dir++) {
        const relLayout = stationLayouts[dir];
        if (!relLayout) continue;

        const station = clearStationGround(grid, relLayout.pieces, { x, y });
        if (!station) continue;
        const { stationTiles, maxGroundZ } = station;

        const stationStartTile = stationTiles[0]!;
        const exitStationTile = stationTiles[3]!;
        // A dry station at the shoreline may need raising to clear water
        // immediately beyond either end. Check the runway at that height.
        const fwd = dirDelta(dir);
        let runwayZ = maxGroundZ;
        for (let k = -3; k <= 4; k++) {
          if (k === 0) continue;
          const end = k > 0 ? exitStationTile : stationStartTile;
          const water = grid.get(end.x + k * fwd.dx, end.y + k * fwd.dy)?.waterHeight;
          if (water) runwayZ = Math.max(runwayZ, water + LAND_STEP_Z);
        }
        const { corridorTiles, aheadClear, behindClear } = countCorridorClearTiles(
          grid,
          stationStartTile,
          exitStationTile,
          dir,
          runwayZ,
        );
        if (aheadClear < 4 || behindClear < 3 || corridorTiles < MIN_CORRIDOR_CLEAR_TILES) continue;

        const hutOptions: Array<{ entrance: StationHutSpec; exit: StationHutSpec; zOffset: number }> = [];

        for (const layout of HUT_LAYOUT_CANDIDATES) {
          const ground = findHutGround(grid, stationTiles, dir, layout);
          if (!ground) continue;
          const minOriginZ = lowestHutStationZ(runwayZ, ground);
          for (const zOffset of STATION_Z_OFFSETS) {
            const huts = hutPairAt(grid, ground, minOriginZ + zOffset);
            if (!huts || !stationTiles.every(p => trackDeckFits(grid, p, huts.entrance.z, spec))) continue;
            hutOptions.push({ ...huts, zOffset: minOriginZ + zOffset - maxGroundZ });
            break;
          }
        }

        if (hutOptions.length === 0) continue;

        const firstHut = hutOptions[0]!;
        const minElev = firstHut.zOffset;
        const flankBonus =
          firstHut.entrance.direction === firstHut.exit.direction &&
          hasClearParallelFlank(grid, stationTiles, firstHut.entrance.z, reverseDir(firstHut.entrance.direction))
            ? 40
            : 0;
        const preScore = corridorTiles * 2 + aheadClear * 6 - nearestPathDist * 6 - minElev * 1.5 + flankBonus;
        geomCandidates.push({
          origin: {
            x: tileToWorld(x),
            y: tileToWorld(y),
            z: hutOptions[0]!.entrance.z,
            direction: dir,
          },
          stationTiles,
          hutOptions,
          corridorTiles,
          nearestPathDist,
          preScore,
          ridge: usesSpecialLayout(spec) ? 0 : ridgeAhead(grid, exitStationTile, dir, firstHut.entrance.z),
        });
      }
    }
  }

  geomCandidates.sort((a, b) => b.preScore - a.preScore);

  // Stage 2: run path A* only on top-ranked spaced candidates until `maxSites` are verified.
  const selected: CustomCoasterStationSite[] = [];
  const maxCheck = Math.max(maxSites * 6, 30);
  let checked = 0;

  // Give ridges their own small search budget. Otherwise open fields
  // fill the menu before the first hillside reaches path planning.
  const ridgeSites = geomCandidates.filter(c => c.ridge > 0)
    .sort((a, b) => (b.preScore + Math.min(30, b.ridge) * 5) - (a.preScore + Math.min(30, a.ridge) * 5));
  const target = Math.min(opts.preferTunnels ? 3 : 1, opts.preferTunnels ? maxSites : maxSites - 1);
  let probes = 0;
  function consider(cand: GeomCandidate, seekTunnel: boolean) {
    const anchor = { x: worldToTile(cand.origin.x), y: worldToTile(cand.origin.y) };
    const tooClose = selected.some((s) => {
      const existingAnchor = { x: worldToTile(s.origin.x), y: worldToTile(s.origin.y) };
      return manhattan(existingAnchor, anchor) < MIN_SITE_SPACING;
    });
    if (tooClose) return;
    if (seekTunnel) probes++;
    else checked++;

    for (const hut of cand.hutOptions) {
      const origin: TrackHead = { ...cand.origin, z: hut.entrance.z };
      const stationPieces = stationPiecesAt(origin, segmentsByType);
      if (!stationPieces) continue;
      const runwayKeys = stationRunwayKeys(cand.stationTiles, origin.direction);
      const paths = routeStationPaths(grid, origin, stationPieces, segmentsByType, hut.entrance, hut.exit, runwayKeys);
      if (!paths) continue;

      const reserved = [...hutClearanceSpans(hut.entrance, hut.exit), ...plannedPathTilesToSpans(paths)];
      const tunnel = seekTunnel ? stationTunnel(grid, origin, spec, segmentsByType, reserved) : undefined;
      if (seekTunnel && !tunnel) return;
      if (!tunnel && !starterFootprint(grid, origin, spec, segmentsByType, reserved, 2500)) continue;

      const score = cand.preScore - queuePenalty(paths.queue.length, CUSTOM_COASTER_QUEUE) - paths.exitPath.length;
      selected.push({
        origin,
        rideItem,
        spec,
        stationTiles: cand.stationTiles,
        entrance: hut.entrance,
        exit: hut.exit,
        queue: paths.queue,
        exitPath: paths.exitPath,
        tunnel,
        openBuildTiles: cand.corridorTiles,
        nearestPathDist: cand.nearestPathDist,
        score,
      });
      break;
    }
  }

  const normal = geomCandidates.values();
  function fill(limit: number) {
    while (selected.length < limit && checked < maxCheck) {
      const next = normal.next();
      if (next.done) break;
      consider(next.value, false);
    }
  }
  if (!opts.preferTunnels && maxSites > 0) fill(1);
  const byScore = (a: CustomCoasterStationSite, b: CustomCoasterStationSite) => b.score - a.score;
  const initial = selected.length;
  for (const cand of ridgeSites) {
    const found = selected.length - initial;
    if (target <= 0 || probes >= (opts.preferTunnels ? 24 : 8) || found >= target + 2) break;
    if (found >= target && selected.slice(initial).filter(s => s.queue.length >= CUSTOM_COASTER_QUEUE).length >= target) break;
    consider(cand, true);
  }
  // Compare alternatives before committing to a short queue at the first ridge.
  const shortlist = selected.splice(initial).sort(byScore);
  selected.push(...shortlist.slice(0, target));
  fill(maxSites);
  const ordinary = selected.filter(s => !s.tunnel).sort(byScore);
  const tunnels = selected.filter(s => s.tunnel).sort(byScore);
  ordinary.splice(opts.preferTunnels ? 0 : 1, 0, ...tunnels);
  return ordinary;
}
