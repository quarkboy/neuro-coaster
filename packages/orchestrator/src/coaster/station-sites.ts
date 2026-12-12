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
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import {
  addOccupiedSpans,
  buildOccupiedSpans,
  isImpulseShuttle,
  IMPULSE_SPIKES,
  getSupportedMacroElements,
  isTrackFootprintClear,
  maxTrackHeightZ,
} from "./catalog.ts";
import { canCloseCircuit } from "./router.ts";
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
    if (!tile || !tile.owned || !grid.isClearForBuilding(x, y, true)) return null;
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
    if (!tile || !grid.isClearForBuilding(x, y, true)) return null;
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
    if (z - spot.surfaceZ > MAX_HUT_HEIGHT_Z) return null;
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
  station: { stationTiles: readonly TileXY[]; origin: TrackHead; entrance: StationHutSpec; exit: StationHutSpec },
): boolean {
  const z = station.origin.z;
  const tiles: TileXY[] = [...station.stationTiles, station.entrance, station.exit];
  for (const t of tiles) {
    const cell = grid.get(t.x, t.y);
    if (!cell || !grid.isClearForBuilding(t.x, t.y, true) || effectiveGroundZ(cell) > z) return false;
  }
  for (const hut of [station.entrance, station.exit]) {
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

/** Reserve a viable first climb and return route, or the entire open-ended spike. */
function starterFits(
  grid: TileGrid,
  origin: TrackHead,
  spec: CoasterRideSpec,
  segments: Map<number, TrackSegmentInfo>,
  reserved: PieceTile[],
  maxNodes: number,
): boolean {
  const shuttle = isImpulseShuttle(spec);
  const starters = shuttle
    ? IMPULSE_SPIKES.map((m) => m.pieces.map((piece) => piece.type))
    : spec.flags.curvedLift && !spec.flags.chainLift
      ? getSupportedMacroElements(spec, segments).filter((m) => m.category === "lift").map((m) => m.pieces.map((p) => p.type))
      : [[E.FLAT_TO_UP_25, E.UP_25, E.UP_25_TO_FLAT]];
  const maxHeightAboveGroundZ = maxTrackHeightZ(spec);
  return starters.some((starter) => {
    const walk = walkTrack([...CUSTOM_STATION_TYPES, ...starter], segments, origin);
    if (!walk) return false;
    const station = walk.pieces.slice(0, CUSTOM_STATION_TYPES.length).flatMap((p) => p.tiles);
    const climb = walk.pieces.slice(CUSTOM_STATION_TYPES.length).flatMap((p) => p.tiles);
    const spans = buildOccupiedSpans([...station, ...reserved]);
    if (!isTrackFootprintClear(grid, climb, spans, { maxHeightAboveGroundZ })) return false;
    if (shuttle) return true;
    addOccupiedSpans(spans, climb);
    return canCloseCircuit(grid, walk.end, origin, spec, segments, spans, {
      maxNodes, allowChainClimb: true, maxHeightAboveGroundZ,
    });
  });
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
  if (!starterFits(grid, origin, site.spec, segmentsByType, reserved, 4000)) return null;

  return { ...site, queue: paths.queue, exitPath: paths.exitPath };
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
    if (!cell || !grid.isClearForBuilding(px, py, true) || effectiveGroundZ(cell) > originZ) {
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
      grid.isClearForBuilding(ex, ey, true) &&
      grid.isClearForBuilding(xx, xy, true) &&
      effectiveGroundZ(ec) <= originZ &&
      effectiveGroundZ(xc) <= originZ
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
      t.owned &&
      !t.isParkEntrance &&
      t.waterHeight === 0 &&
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
      t.owned &&
      !t.isParkEntrance &&
      t.waterHeight === 0 &&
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
      if (!t || !t.owned || t.isParkEntrance || t.waterHeight > 0) continue;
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
  opts: { maxSites?: number } = {},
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
  }

  const geomCandidates: GeomCandidate[] = [];

  for (let y = bounds.minY; y <= bounds.maxY; y += 2) {
    for (let x = bounds.minX; x <= bounds.maxX; x += 2) {
      const anchor = grid.get(x, y);
      if (!anchor || !anchor.owned || !grid.isClearForBuilding(x, y, true)) continue;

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
        const { corridorTiles, aheadClear, behindClear } = countCorridorClearTiles(
          grid,
          stationStartTile,
          exitStationTile,
          dir,
          maxGroundZ,
        );
        if (aheadClear < 4 || behindClear < 3 || corridorTiles < MIN_CORRIDOR_CLEAR_TILES) continue;

        const hutOptions: Array<{ entrance: StationHutSpec; exit: StationHutSpec; zOffset: number }> = [];

        for (const layout of HUT_LAYOUT_CANDIDATES) {
          const ground = findHutGround(grid, stationTiles, dir, layout);
          if (!ground) continue;
          const minOriginZ = lowestHutStationZ(maxGroundZ, ground);
          for (const zOffset of STATION_Z_OFFSETS) {
            const huts = hutPairAt(grid, ground, minOriginZ + zOffset);
            if (!huts) continue;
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
        });
      }
    }
  }

  geomCandidates.sort((a, b) => b.preScore - a.preScore);

  // Stage 2: run path A* only on top-ranked spaced candidates until `maxSites` are verified.
  const selected: CustomCoasterStationSite[] = [];
  const maxCheck = Math.max(maxSites * 6, 30);
  let checked = 0;

  for (const cand of geomCandidates) {
    if (selected.length >= maxSites || checked >= maxCheck) break;
    const anchor = { x: worldToTile(cand.origin.x), y: worldToTile(cand.origin.y) };
    const tooClose = selected.some((s) => {
      const existingAnchor = { x: worldToTile(s.origin.x), y: worldToTile(s.origin.y) };
      return manhattan(existingAnchor, anchor) < MIN_SITE_SPACING;
    });
    if (tooClose) continue;
    checked++;

    for (const hut of cand.hutOptions) {
      const origin: TrackHead = { ...cand.origin, z: hut.entrance.z };
      const stationPieces = stationPiecesAt(origin, segmentsByType);
      if (!stationPieces) continue;
      const runwayKeys = stationRunwayKeys(cand.stationTiles, origin.direction);
      const paths = routeStationPaths(grid, origin, stationPieces, segmentsByType, hut.entrance, hut.exit, runwayKeys);
      if (!paths) continue;

      const reserved = [...hutClearanceSpans(hut.entrance, hut.exit), ...plannedPathTilesToSpans(paths)];
      if (!starterFits(grid, origin, spec, segmentsByType, reserved, 2500)) continue;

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
        openBuildTiles: cand.corridorTiles,
        nearestPathDist: cand.nearestPathDist,
        score,
      });
      break;
    }
  }

  return selected.sort((a, b) => b.score - a.score);
}
