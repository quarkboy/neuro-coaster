import {
  CLEARANCE_Z,
  LAND_STEP_Z,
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
  buildOccupiedSpans,
  maxTrackHeightZ,
} from "./catalog.ts";
import { canCloseCircuit } from "./router.ts";
import { findPath, pathToSimulatedSteps, type PathEndpoint, type PlannedPathTile, type ZInterval } from "../solver/pathfinder.ts";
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

const MAX_HUT_HEIGHT = 64;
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

interface HutOffsetCandidate {
  stationIdx: number;
  sideOffset: 1 | 3;
}

const HUT_LAYOUT_CANDIDATES: ReadonlyArray<{ entrance: HutOffsetCandidate; exit: HutOffsetCandidate }> = [
  // Both on left side of station (facing exit): exit near front, entrance further back
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 3 } },
  { entrance: { stationIdx: 0, sideOffset: 3 }, exit: { stationIdx: 3, sideOffset: 3 } },
  // Both on right side of station
  { entrance: { stationIdx: 1, sideOffset: 1 }, exit: { stationIdx: 2, sideOffset: 1 } },
  { entrance: { stationIdx: 0, sideOffset: 1 }, exit: { stationIdx: 3, sideOffset: 1 } },
  // Split sides
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 1 } },
  { entrance: { stationIdx: 1, sideOffset: 1 }, exit: { stationIdx: 2, sideOffset: 3 } },
];

function hutDoorstep(hut: StationHutSpec): PathEndpoint {
  const outDir = reverseDir(hut.direction);
  const d = dirDelta(outDir);
  return { x: hut.x + d.dx, y: hut.y + d.dy, z: hut.z, fromDir: outDir };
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
  opts?: { allowDirectQueueConnection?: boolean },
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

  const queue = findPath(grid.withSimulatedPaths(pathToSimulatedSteps(exitPath)), qStart, [], {
    isQueue: true,
    connectToAnyExistingPath: true,
    blockedTiles: new Set([...hutKeys, ...extra]),
    blockedZIntervals: trackZ,
    allowDirectQueueConnection: opts?.allowDirectQueueConnection,
    maxIterations: 4000,
  });
  if (!queue) return null;

  return { exitPath, queue };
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

  const mod = (v: number): number => ((v % LAND_STEP_Z) + LAND_STEP_Z) % LAND_STEP_Z;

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

        const stationTiles: TileXY[] = [];
        let stationClear = true;
        let maxGroundZ = -Infinity;

        for (const wp of relLayout.pieces) {
          const tx = x + worldToTile(wp.x);
          const ty = y + worldToTile(wp.y);
          const tile = grid.get(tx, ty);
          if (!tile || !tile.owned || !grid.isClearForBuilding(tx, ty, true)) {
            stationClear = false;
            break;
          }
          stationTiles.push({ x: tx, y: ty });
          maxGroundZ = Math.max(maxGroundZ, effectiveGroundZ(tile));
        }
        if (!stationClear || stationTiles.length !== 4) continue;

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
          const entStation = stationTiles[layout.entrance.stationIdx]!;
          const exitStation = stationTiles[layout.exit.stationIdx]!;
          const entSideDir = (dir + layout.entrance.sideOffset) & 3;
          const exitSideDir = (dir + layout.exit.sideOffset) & 3;
          const entDelta = dirDelta(entSideDir);
          const exitDelta = dirDelta(exitSideDir);

          const entX = entStation.x + entDelta.dx;
          const entY = entStation.y + entDelta.dy;
          const exitX = exitStation.x + exitDelta.dx;
          const exitY = exitStation.y + exitDelta.dy;
          if (entX === exitX && entY === exitY) continue;

          const entGround = grid.get(entX, entY);
          const exitGround = grid.get(exitX, exitY);
          if (
            !entGround ||
            !exitGround ||
            !grid.isClearForBuilding(entX, entY, true) ||
            !grid.isClearForBuilding(exitX, exitY, true)
          ) {
            continue;
          }

          const reqZ = Math.max(maxGroundZ, effectiveGroundZ(entGround), effectiveGroundZ(exitGround));
          let minOriginZ = Math.ceil(reqZ / 8) * 8;
          if (mod(minOriginZ) !== mod(entGround.surfaceZ)) {
            minOriginZ += 8;
          }

          for (const zOffset of STATION_Z_OFFSETS) {
            const originZ = minOriginZ + zOffset;
            if (originZ - entGround.surfaceZ > MAX_HUT_HEIGHT || originZ - exitGround.surfaceZ > MAX_HUT_HEIGHT) {
              continue;
            }
            const entrance: StationHutSpec = {
              x: entX,
              y: entY,
              z: originZ,
              direction: reverseDir(entSideDir),
            };
            const exit: StationHutSpec = {
              x: exitX,
              y: exitY,
              z: originZ,
              direction: reverseDir(exitSideDir),
            };
            if (
              grid.hasWallBetween(entrance.x, entrance.y, reverseDir(entrance.direction)) ||
              grid.hasWallBetween(exit.x, exit.y, reverseDir(exit.direction))
            ) {
              continue;
            }
            hutOptions.push({ entrance, exit, zOffset: originZ - maxGroundZ });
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

    const relLayout = stationLayouts[cand.origin.direction]!;
    for (const hut of cand.hutOptions) {
      const origin: TrackHead = { ...cand.origin, z: hut.entrance.z };
      const stationPieces: CoasterSimPieceInput[] = relLayout.pieces.map((wp, i) => ({
        type: CUSTOM_STATION_TYPES[i]!,
        x: origin.x + wp.x,
        y: origin.y + wp.y,
        z: origin.z,
        direction: origin.direction,
      }));
      const runwayKeys = stationRunwayKeys(cand.stationTiles, origin.direction);
      const paths = routeStationPaths(grid, origin, stationPieces, segmentsByType, hut.entrance, hut.exit, runwayKeys);
      if (!paths) continue;

      // Confirm a starter lift out of this station still has a collision-free return path back to it.
      const starterWalk = walkTrack(
        [...CUSTOM_STATION_TYPES, E.FLAT_TO_UP_25, E.UP_25, E.UP_25_TO_FLAT],
        segmentsByType,
        origin,
      );
      if (!starterWalk) continue;
      const occTiles: PieceTile[] = [
        ...starterWalk.pieces.flatMap((wp) => wp.tiles),
        { x: hut.entrance.x, y: hut.entrance.y, lowZ: origin.z, highZ: origin.z + 56 },
        { x: hut.exit.x, y: hut.exit.y, lowZ: origin.z, highZ: origin.z + 56 },
        ...plannedPathTilesToSpans(paths),
      ];
      if (
        !canCloseCircuit(grid, starterWalk.end, origin, spec, segmentsByType, buildOccupiedSpans(occTiles), {
          maxNodes: 2500,
          allowChainClimb: true,
          maxHeightAboveGroundZ: maxTrackHeightZ(spec),
        })
      ) {
        continue;
      }

      const score = cand.preScore - (paths.queue.length + paths.exitPath.length) * 4;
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

  return selected;
}
