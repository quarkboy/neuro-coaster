import type {
  EngineActionCall,
  EngineActionResult,
  InventedRideInfo,
  RideSummary,
  TileSummary,
  TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { DIR_DELTAS, type TileGrid } from "../world/tile-grid.ts";
import { findCandidateSites, type RelativeTileOffset } from "./footprints.ts";
import {
  findPath,
  pathToActionCalls,
  pathToSimulatedSteps,
  type FootpathStyleConfig,
  type PathEndpoint,
  type PlannedPathTile,
  type ZInterval,
} from "./pathfinder.ts";
import type { ParsedTd6 } from "./td6.ts";

export interface FlatRideSpec {
  rideType: number;
  trackType: number;
  tileMask: RelativeTileOffset[];
  needsEntranceExit: boolean;
  defaultPrice: number;
}

const MASK_1X1: RelativeTileOffset[] = [{ dx: 0, dy: 0 }];

const MASK_2X2: RelativeTileOffset[] = [
  { dx: 0, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 1, dy: 0 },
  { dx: 1, dy: 1 },
];

const MASK_3X3_CENTERED: RelativeTileOffset[] = [
  { dx: -1, dy: -1 },
  { dx: -1, dy: 0 },
  { dx: -1, dy: 1 },
  { dx: 0, dy: -1 },
  { dx: 0, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 1, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 1, dy: 1 },
];

const MASK_4X4: RelativeTileOffset[] = [];
for (let dx = 0; dx < 4; dx++) {
  for (let dy = 0; dy < 4; dy++) {
    MASK_4X4.push({ dx, dy });
  }
}

const MASK_1X4_CENTERED: RelativeTileOffset[] = [
  { dx: -2, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 0 },
  { dx: 1, dy: 0 },
];

const MASK_1X5_CENTERED: RelativeTileOffset[] = [
  { dx: -2, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 0 },
  { dx: 1, dy: 0 },
  { dx: 2, dy: 0 },
];

/**
 * Exact OpenRCT2 `RideType -> FlatRideSpec` mapping verified against
 * `src/openrct2/ride/Ride.h`, `src/openrct2/ride/ted/TrackElemType.h`, and `TED.FlatRide.h`.
 */
export const FLAT_RIDE_SPECS: Record<number, FlatRideSpec> = {
  // Shops & Facilities (1x1 walk-up, no entrance/exit huts)
  28: { rideType: 28, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 15 }, // Food Stall
  30: { rideType: 30, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 15 }, // Drink Stall
  32: { rideType: 32, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 25 }, // Shop / Souvenir
  35: { rideType: 35, trackType: 264, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 25 }, // Information Kiosk
  36: { rideType: 36, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 0 },  // Toilets
  45: { rideType: 45, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 0 },  // Cash Machine
  48: { rideType: 48, trackType: 262, tileMask: MASK_1X1, needsEntranceExit: false, defaultPrice: 0 },  // First Aid

  // 2x2 Flat Rides
  21: { rideType: 21, trackType: 258, tileMask: MASK_2X2, needsEntranceExit: true, defaultPrice: 15 }, // Spiral Slide
  38: { rideType: 38, trackType: 258, tileMask: MASK_2X2, needsEntranceExit: true, defaultPrice: 20 }, // Motion Simulator

  // 3x3 Centered Flat Rides
  33: { rideType: 33, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Merry-Go-Round
  39: { rideType: 39, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 20 }, // 3D Cinema
  40: { rideType: 40, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 25 }, // Top Spin
  41: { rideType: 41, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Space Rings
  46: { rideType: 46, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 20 }, // Twist
  47: { rideType: 47, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Haunted House
  49: { rideType: 49, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Circus
  71: { rideType: 71, trackType: 266, tileMask: MASK_3X3_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Crooked House

  // 4x4 Flat Rides
  25: { rideType: 25, trackType: 259, tileMask: MASK_4X4, needsEntranceExit: true, defaultPrice: 20 }, // Dodgems
  70: { rideType: 70, trackType: 259, tileMask: MASK_4X4, needsEntranceExit: true, defaultPrice: 20 }, // Flying Saucers
  81: { rideType: 81, trackType: 259, tileMask: MASK_4X4, needsEntranceExit: true, defaultPrice: 25 }, // Enterprise

  // 1x4 / 1x5 Flat Rides
  26: { rideType: 26, trackType: 261, tileMask: MASK_1X5_CENTERED, needsEntranceExit: true, defaultPrice: 20 }, // Swinging Ship
  27: { rideType: 27, trackType: 263, tileMask: MASK_1X4_CENTERED, needsEntranceExit: true, defaultPrice: 25 }, // Swinging Inverter Ship
  37: { rideType: 37, trackType: 265, tileMask: MASK_1X4_CENTERED, needsEntranceExit: true, defaultPrice: 15 }, // Ferris Wheel
  77: { rideType: 77, trackType: 257, tileMask: MASK_1X4_CENTERED, needsEntranceExit: true, defaultPrice: 20 }, // Magic Carpet
};

export interface PlacementOutcome {
  ok: boolean;
  rideId?: number;
  name?: string;
  cost: number;
  queueTiles: number;
  exitTiles: number;
  error?: string;
}

export function rotateTileOffset(dx: number, dy: number, dir: number): RelativeTileOffset {
  switch (dir & 3) {
    case 1:
      return { dx: dy, dy: -dx };
    case 2:
      return { dx: -dx, dy: -dy };
    case 3:
      return { dx: -dy, dy: dx };
    case 0:
    default:
      return { dx, dy };
  }
}

export function rotateCoordsXY(x: number, y: number, dir: number): { x: number; y: number } {
  switch (dir & 3) {
    case 1:
      return { x: y, y: -x };
    case 2:
      return { x: -x, y: -y };
    case 3:
      return { x: -y, y: x };
    case 0:
    default:
      return { x, y };
  }
}

const COORDS_DELTA: ReadonlyArray<{ x: number; y: number }> = [
  { x: -32, y: 0 },
  { x: 0, y: 32 },
  { x: 32, y: 0 },
  { x: 0, y: -32 },
];

export interface WalkedTd6Placement {
  originX: number;
  originY: number;
  originZ: number;
  rotation: number;
  trackCalls: Array<{
    x: number;
    y: number;
    z: number;
    direction: number;
    trackType: number;
    brakeSpeed: number;
    colourScheme: number;
    seatRotation: number;
    trackPlaceFlags: number;
  }>;
  entrances: Array<{
    x: number;
    y: number;
    z: number;
    direction: number;
    isExit: boolean;
  }>;
  occupiedMask: RelativeTileOffset[];
}

export function buildWalkedTd6(
  td6: ParsedTd6,
  originTileX: number,
  originTileY: number,
  originZ: number,
  originRotation: number,
  segmentsByType: Map<number, TrackSegmentInfo>,
): WalkedTd6Placement | null {
  let curX = originTileX * 32;
  let curY = originTileY * 32;
  let curZ = originZ;
  let rot = originRotation & 3;

  const trackCalls: WalkedTd6Placement["trackCalls"] = [];
  const occupiedSet = new Set<string>();
  const occupiedMask: RelativeTileOffset[] = [];

  for (const el of td6.trackElements) {
    const seg = segmentsByType.get(el.type);
    if (!seg) {
      return null;
    }

    const tempZ = curZ - seg.beginZ;
    const trackPlaceFlags = (el.hasChain ? 1 : 0) | (el.isInverted ? 2 : 0);

    trackCalls.push({
      x: curX,
      y: curY,
      z: tempZ,
      direction: rot & 3,
      trackType: el.type,
      brakeSpeed: el.brakeBoosterSpeed,
      colourScheme: el.colourScheme,
      seatRotation: el.seatRotation,
      trackPlaceFlags,
    });

    for (const seq of seg.elements) {
      const seqOff = rotateCoordsXY(seq.x, seq.y, rot & 3);
      const tx = Math.floor((curX + seqOff.x) / 32);
      const ty = Math.floor((curY + seqOff.y) / 32);
      const k = `${tx - originTileX},${ty - originTileY}`;
      if (!occupiedSet.has(k)) {
        occupiedSet.add(k);
        occupiedMask.push({ dx: tx - originTileX, dy: ty - originTileY });
      }
    }

    const rotatedDelta = rotateCoordsXY(seg.endX, seg.endY, rot);
    curX += rotatedDelta.x;
    curY += rotatedDelta.y;
    curZ = curZ - seg.beginZ + seg.endZ;

    rot = (rot + seg.endDirection - seg.beginDirection) & 3;
    if (seg.endDirection & 4) {
      rot |= 4;
    } else {
      const step = COORDS_DELTA[rot];
      curX += step.x;
      curY += step.y;
    }
  }

  const entrances = td6.entranceElements.map((ent) => {
    const off = rotateTileOffset(ent.tileX, ent.tileY, originRotation & 3);
    return {
      x: (originTileX + off.dx) * 32,
      y: (originTileY + off.dy) * 32,
      z: originZ + ent.zUnits * 8,
      direction: ((originRotation & 3) + ent.direction) & 3,
      isExit: ent.isExit,
    };
  });

  return {
    originX: originTileX * 32,
    originY: originTileY * 32,
    originZ,
    rotation: originRotation & 3,
    trackCalls,
    entrances,
    occupiedMask,
  };
}

export async function resolveFootpathStyle(client: IpcClient): Promise<FootpathStyleConfig> {
  const surfaces = await client.getObjects("footpath_surface");
  const railings = await client.getObjects("footpath_railings");
  if (surfaces.objects.length > 0 && railings.objects.length > 0) {
    const regularSurface =
      surfaces.objects.find((o) => !o.identifier.toLowerCase().includes("queue")) ??
      surfaces.objects[0];
    const queueSurface =
      surfaces.objects.find((o) => o.identifier.toLowerCase().includes("queue_blue")) ??
      surfaces.objects.find((o) => o.identifier.toLowerCase().includes("queue")) ??
      regularSurface;
    return {
      surfaceObject: regularSurface.index,
      queueSurfaceObject: queueSurface.index,
      railingsObject: railings.objects[0].index,
      isLegacyPathObject: false,
    };
  }
  const legacy = await client.getObjects("footpath");
  const idx = legacy.objects[0]?.index ?? 0;
  return {
    surfaceObject: idx,
    queueSurfaceObject: idx,
    railingsObject: 0,
    isLegacyPathObject: true,
  };
}

function computeAnimationStepDelay(callsCount: number, animateBuild?: boolean): number {
  if (!animateBuild || callsCount <= 0) return 0;
  return Math.min(130, Math.max(45, Math.floor(3200 / Math.max(1, callsCount))));
}

function getEffectiveGroundZ(t: TileSummary): number {
  let effZ = (t.slope & 0x10) !== 0 ? t.surfaceZ + 32 : t.slope !== 0 ? t.surfaceZ + 16 : t.surfaceZ;
  if (t.waterHeight > 0 && t.waterHeight + 16 > effZ) {
    effZ = t.waterHeight + 16;
  }
  return effZ;
}

async function rollbackPlacedBuild(
  client: IpcClient,
  rideId: number,
  calls: EngineActionCall[],
  results: EngineActionResult[],
): Promise<void> {
  const rollbackCalls: EngineActionCall[] = [];
  for (let i = results.length - 1; i >= 0; i--) {
    const call = calls[i];
    const res = results[i];
    if (call?.action === "footpathplace" && res?.ok) {
      rollbackCalls.push({
        action: "footpathremove",
        args: {
          x: call.args.x,
          y: call.args.y,
          z: call.args.z,
        },
      });
    }
  }
  rollbackCalls.push({ action: "ridedemolish", args: { ride: rideId, modifyType: 0 } });
  await client.executeBatch(rollbackCalls, false);
}

/**
 * Finds perimeter tiles adjacent to `footprintTiles` suitable for entrance/exit huts
 * (clear, owned, flat or matching `z`, pointing inward toward the ride footprint).
 */
function findEntranceExitPairs(
  grid: TileGrid,
  footprintTiles: Array<{ x: number; y: number }>,
  baseZ: number,
): Array<{
  entrance: { x: number; y: number; direction: number };
  exit: { x: number; y: number; direction: number };
}> {
  const fpSet = new Set(footprintTiles.map((t) => `${t.x},${t.y}`));
  const spots: Array<{ x: number; y: number; direction: number }> = [];
  const seen = new Set<string>();

  for (const t of footprintTiles) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const nx = t.x + dx;
      const ny = t.y + dy;
      const key = `${nx},${ny}`;
      if (fpSet.has(key) || seen.has(key)) continue;
      if (grid.hasWallBetween(t.x, t.y, dir) || grid.hasWallBetween(nx, ny, dir)) continue;
      if (!grid.isClearForBuilding(nx, ny, true)) continue;
      const tile = grid.get(nx, ny);
      if (!tile || getEffectiveGroundZ(tile) > baseZ || baseZ - tile.surfaceZ > 64) continue;
      seen.add(key);
      // `direction` points FROM the hut tile INTO the ride tile (reverse of outward step `dir`).
      spots.push({ x: nx, y: ny, direction: (dir + 2) & 3 });
    }
  }

  const separatedPairs: Array<{
    entrance: { x: number; y: number; direction: number };
    exit: { x: number; y: number; direction: number };
  }> = [];
  const adjacentPairs: Array<{
    entrance: { x: number; y: number; direction: number };
    exit: { x: number; y: number; direction: number };
  }> = [];

  for (let i = 0; i < spots.length; i++) {
    for (let j = 0; j < spots.length; j++) {
      if (i === j) continue;
      const dist = Math.abs(spots[i].x - spots[j].x) + Math.abs(spots[i].y - spots[j].y);
      const pair = { entrance: spots[i], exit: spots[j] };
      if (dist >= 2) {
        separatedPairs.push(pair);
      } else {
        adjacentPairs.push(pair);
      }
    }
  }
  return [...separatedPairs, ...adjacentPairs].slice(0, 24);
}

function getBlockedFootprintSet(
  footprintTiles: Array<{ x: number; y: number }>,
  extra?: Array<{ x: number; y: number }>,
): Set<string> {
  const s = new Set<string>();
  for (const t of footprintTiles) s.add(`${t.x},${t.y}`);
  for (const t of extra ?? []) s.add(`${t.x},${t.y}`);
  return s;
}

export function buildTd6TrackZIntervals(
  td6: ParsedTd6,
  walked: WalkedTd6Placement,
  segmentsByType: Map<number, TrackSegmentInfo>,
): Map<string, ZInterval[]> {
  const map = new Map<string, ZInterval[]>();
  for (let i = 0; i < td6.trackElements.length; i++) {
    const el = td6.trackElements[i];
    const tc = walked.trackCalls[i];
    const seg = segmentsByType.get(el.type);
    if (!tc || !seg) continue;
    for (const seq of seg.elements) {
      const off = rotateCoordsXY(seq.x, seq.y, tc.direction & 3);
      const tx = Math.floor((tc.x + off.x) / 32);
      const ty = Math.floor((tc.y + off.y) / 32);
      const lowZ = tc.z + seq.z;
      const highZ = lowZ + 32;
      const k = `${tx},${ty}`;
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push({ lowZ, highZ });
    }
  }
  return map;
}

export interface FlatRidePlan {
  baseZ: number;
  stallDir: number;
  chosenPair: {
    entrance: { x: number; y: number; direction: number };
    exit: { x: number; y: number; direction: number };
  } | null;
  planExit: PlannedPathTile[];
  planQueue: PlannedPathTile[];
}

export function planFlatRideOrStallAtSite(
  grid: TileGrid,
  site: { x: number; y: number; baseZ: number; nearestPathZ?: number; tiles: Array<{ x: number; y: number }> },
  item: { rideType: number },
  preferredBaseZ?: number,
): FlatRidePlan | null {
  const spec = FLAT_RIDE_SPECS[item.rideType];
  if (!spec) return null;

  let minGroundZ = site.baseZ;
  let maxEffGroundZ = site.baseZ;
  for (const t of site.tiles) {
    const tile = grid.get(t.x, t.y);
    if (!tile || !tile.owned) return null;
    if (tile.surfaceZ < minGroundZ) minGroundZ = tile.surfaceZ;
    const eff = getEffectiveGroundZ(tile);
    if (eff > maxEffGroundZ) maxEffGroundZ = eff;
  }

  const candidateZs: number[] = [];
  if (maxEffGroundZ - minGroundZ <= 64) {
    candidateZs.push(maxEffGroundZ);
  }
  const nearZ = site.nearestPathZ;
  if (
    nearZ !== undefined &&
    nearZ > maxEffGroundZ &&
    nearZ <= maxEffGroundZ + 48 &&
    nearZ - minGroundZ <= 64
  ) {
    candidateZs.push(nearZ);
  }
  const stepUpZ = maxEffGroundZ + 16;
  if (stepUpZ - minGroundZ <= 64) {
    candidateZs.push(stepUpZ);
  }

  const zLevels = [...new Set(candidateZs)].sort((a, b) => a - b);
  if (preferredBaseZ !== undefined) {
    const idx = zLevels.indexOf(preferredBaseZ);
    if (idx > 0) {
      zLevels.splice(idx, 1);
      zLevels.unshift(preferredBaseZ);
    }
  }

  const reachableSet = !spec.needsEntranceExit
    ? new Set(grid.getReachablePathTiles().map((p) => `${p.x},${p.y}`))
    : null;

  for (const z of zLevels) {
    if (!spec.needsEntranceExit) {
      const adjPaths = grid.getAdjacentPaths(site.x, site.y).filter((p) => {
        if (
          p.pathIsQueue ||
          p.pathSlopeDir !== null ||
          p.pathZ !== z ||
          !reachableSet!.has(`${p.x},${p.y}`)
        ) {
          return false;
        }
        const delta = DIR_DELTAS.find((d) => d.dx === p.x - site.x && d.dy === p.y - site.y);
        return delta ? !grid.hasWallBetween(site.x, site.y, delta.dir) : false;
      });
      if (adjPaths.length > 0) {
        const target = adjPaths[0];
        const delta = DIR_DELTAS.find((d) => d.dx === target.x - site.x && d.dy === target.y - site.y);
        return {
          baseZ: z,
          stallDir: delta ? delta.dir : 0,
          chosenPair: null,
          planExit: [],
          planQueue: [],
        };
      }

      const blocked = new Set<string>([`${site.x},${site.y}`]);
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (grid.hasWallBetween(site.x, site.y, dir)) continue;
        const path = findPath(
          grid,
          { x: site.x + dx, y: site.y + dy, z, fromDir: dir },
          [],
          {
            isQueue: false,
            connectToAnyExistingPath: true,
            blockedTiles: blocked,
            requireFlatStart: true,
            maxIterations: 800,
          },
        );
        if (path) {
          return {
            baseZ: z,
            stallDir: dir,
            chosenPair: null,
            planExit: path,
            planQueue: [],
          };
        }
      }
      continue;
    }

    const pairs = findEntranceExitPairs(grid, site.tiles, z);
    for (const pair of pairs) {
      const entOutDir = (pair.entrance.direction + 2) & 3;
      const entDelta = DIR_DELTAS.find((d) => d.dir === entOutDir)!;
      const qStart: PathEndpoint = {
        x: pair.entrance.x + entDelta.dx,
        y: pair.entrance.y + entDelta.dy,
        z,
        fromDir: entOutDir,
      };

      const exitOutDir = (pair.exit.direction + 2) & 3;
      const exitDelta = DIR_DELTAS.find((d) => d.dir === exitOutDir)!;
      const eStart: PathEndpoint = {
        x: pair.exit.x + exitDelta.dx,
        y: pair.exit.y + exitDelta.dy,
        z,
        fromDir: exitOutDir,
      };

      const blockedForExit = getBlockedFootprintSet(site.tiles, [
        pair.entrance,
        pair.exit,
        { x: qStart.x, y: qStart.y },
      ]);
      const exitPath = findPath(grid, eStart, [], {
        isQueue: false,
        connectToAnyExistingPath: true,
        blockedTiles: blockedForExit,
        maxIterations: 1500,
      });
      if (!exitPath) continue;

      const gridAfterExit = grid.withSimulatedPaths(pathToSimulatedSteps(exitPath));
      const blockedForQueue = getBlockedFootprintSet(site.tiles, [pair.entrance, pair.exit]);
      const queue = findPath(gridAfterExit, qStart, [], {
        isQueue: true,
        connectToAnyExistingPath: true,
        blockedTiles: blockedForQueue,
        maxIterations: 1500,
      });
      if (!queue) continue;

      return {
        baseZ: z,
        stallDir: 0,
        chosenPair: pair,
        planExit: exitPath,
        planQueue: queue,
      };
    }
  }

  return null;
}

/**
 * Places a stall (1x1 walk-up) or flat ride (with entrance, exit, queue, and exit path),
 * opens it, and rolls back with `ridedemolish` on any failure.
 */
export async function placeFlatRideOrStall(opts: {
  client: IpcClient;
  grid: TileGrid;
  item: InventedRideInfo;
  existingRides: RideSummary[];
  pathStyle: FootpathStyleConfig;
  customName?: string;
  priceOverride?: number;
  preferredSite?: { x: number; y: number; baseZ?: number };
  animateBuild?: boolean;
}): Promise<PlacementOutcome> {
  const { client, grid, item, existingRides, pathStyle } = opts;
  const spec = FLAT_RIDE_SPECS[item.rideType];
  if (!spec) {
    return {
      ok: false,
      cost: 0,
      queueTiles: 0,
      exitTiles: 0,
      error: `Unsupported flat/stall rideType ${item.rideType} (${item.name})`,
    };
  }

  const flatCandidates = findCandidateSites(grid, {
    width: 1,
    height: 1,
    tileMask: spec.tileMask,
    existingRides,
    rideType: item.rideType,
    maxPathDistance: spec.needsEntranceExit ? 12 : 6,
    limit: 12,
    minSpacing: spec.needsEntranceExit ? 4 : 2,
    requireFlat: true,
  });

  // Fallback to sloped/elevated terrain sites if flat candidates are exhausted or insufficient.
  const elevatedCandidates =
    flatCandidates.length < 6
      ? findCandidateSites(grid, {
          width: 1,
          height: 1,
          tileMask: spec.tileMask,
          existingRides,
          rideType: item.rideType,
          maxPathDistance: spec.needsEntranceExit ? 14 : 8,
          limit: 12,
          minSpacing: spec.needsEntranceExit ? 4 : 2,
          requireFlat: false,
          maxRelief: 48,
        })
      : [];

  const seenKeys = new Set(flatCandidates.map((c) => `${c.x},${c.y}`));
  const candidates = [
    ...flatCandidates,
    ...elevatedCandidates.filter((c) => !seenKeys.has(`${c.x},${c.y}`)),
  ];

  if (opts.preferredSite) {
    const prefIdx = candidates.findIndex(
      (c) => c.x === opts.preferredSite!.x && c.y === opts.preferredSite!.y,
    );
    if (prefIdx > 0) {
      const [pref] = candidates.splice(prefIdx, 1);
      candidates.unshift(pref);
    } else if (prefIdx === -1) {
      const footprint = spec.tileMask.map((m) => ({
        x: opts.preferredSite!.x + m.dx,
        y: opts.preferredSite!.y + m.dy,
      }));
      if (footprint.every((ft) => grid.isClearForBuilding(ft.x, ft.y, true))) {
        const effZ = Math.max(
          ...footprint.map((ft) => getEffectiveGroundZ(grid.get(ft.x, ft.y)!)),
        );
        candidates.unshift({
          x: opts.preferredSite.x,
          y: opts.preferredSite.y,
          baseZ: opts.preferredSite.baseZ ?? effZ,
          score: 1000,
          nearestPathDist: 1,
          nearestPathZ: effZ,
          tiles: footprint,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      cost: 0,
      queueTiles: 0,
      exitTiles: 0,
      error: `No buildable sites found for ${item.name}`,
    };
  }

  for (const site of candidates) {
    const plan = planFlatRideOrStallAtSite(
      grid,
      site,
      item,
      opts.preferredSite &&
        opts.preferredSite.x === site.x &&
        opts.preferredSite.y === site.y
        ? opts.preferredSite.baseZ
        : undefined,
    );
    if (!plan) continue;

    const { baseZ, stallDir, chosenPair, planExit, planQueue } = plan;

    // Create the ride slot, place track + entrance/exit + paths, and roll back if anything fails.
    const createRes = await client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: item.rideType,
          rideObject: item.objectIndex,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);

    const rideId = createRes.results[0]?.data?.ride;
    if (!createRes.results[0]?.ok || typeof rideId !== "number") {
      continue;
    }

    let totalCost = createRes.results[0].cost;
    const buildCalls: EngineActionCall[] = [
      {
        action: "trackplace",
        args: {
          x: site.x * 32,
          y: site.y * 32,
          z: baseZ,
          direction: spec.needsEntranceExit ? 0 : stallDir,
          ride: rideId,
          trackType: spec.trackType,
          rideType: item.rideType,
          brakeSpeed: 0,
          colour: 0,
          seatRotation: 0,
          trackPlaceFlags: 0,
          isFromTrackDesign: false,
        },
      },
    ];

    if (chosenPair) {
      buildCalls.push(
        {
          action: "rideentranceexitplace",
          args: {
            x: chosenPair.entrance.x * 32,
            y: chosenPair.entrance.y * 32,
            direction: chosenPair.entrance.direction,
            ride: rideId,
            station: 0,
            isExit: false,
          },
        },
        {
          action: "rideentranceexitplace",
          args: {
            x: chosenPair.exit.x * 32,
            y: chosenPair.exit.y * 32,
            direction: chosenPair.exit.direction,
            ride: rideId,
            station: 0,
            isExit: true,
          },
        },
      );
    }

    buildCalls.push(...pathToActionCalls(planExit, pathStyle));
    buildCalls.push(...pathToActionCalls(planQueue, pathStyle));

    if (opts.customName) {
      buildCalls.push({
        action: "ridesetname",
        args: { ride: rideId, name: opts.customName },
      });
    }
    const price = opts.priceOverride ?? spec.defaultPrice;
    buildCalls.push({
      action: "ridesetprice",
      args: { ride: rideId, price, isPrimaryPrice: true },
    });
    buildCalls.push({
      action: "ridesetstatus",
      args: { ride: rideId, status: 1 },
    });

    const stepDelayMs = computeAnimationStepDelay(buildCalls.length, opts.animateBuild);
    const execRes = await client.executeBatch(buildCalls, true, stepDelayMs);
    for (const r of execRes.results) {
      totalCost += r.cost;
    }

    if (execRes.completedCount === buildCalls.length) {
      return {
        ok: true,
        rideId,
        name: opts.customName ?? item.name,
        cost: totalCost,
        queueTiles: planQueue.length,
        exitTiles: planExit.length,
      };
    }

    // Roll back failed partial build cleanly, including any footpaths placed.
    await rollbackPlacedBuild(client, rideId, buildCalls, execRes.results);
  }

  return {
    ok: false,
    cost: 0,
    queueTiles: 0,
    exitTiles: 0,
    error: `All candidate placements failed for ${item.name}`,
  };
}

/**
 * Matches a parsed `.td6` design to an invented ride object in the current park.
 */
export function matchTd6ToInventedRide(
  td6: ParsedTd6,
  inventedRides: InventedRideInfo[],
): InventedRideInfo | undefined {
  const idMatch = inventedRides.find(
    (r) =>
      r.legacyIdentifier &&
      r.legacyIdentifier.trim().toUpperCase() === td6.vehicleObjectId.toUpperCase(),
  );
  if (idMatch) return idMatch;
  return inventedRides.find((r) => r.rideType === td6.rideType);
}

export interface Td6SitePlan {
  originZ: number;
  minOriginZ: number;
  walked: WalkedTd6Placement;
  exitPath: PlannedPathTile[];
  queue: PlannedPathTile[];
  entTile: { x: number; y: number };
  exitTile: { x: number; y: number };
}

export function planTd6AtSite(
  grid: TileGrid,
  td6: ParsedTd6,
  site: { x: number; y: number },
  rot: number,
  segmentsByType: Map<number, TrackSegmentInfo>,
): Td6SitePlan | null {
  const rotWalk = buildWalkedTd6(td6, 20, 20, 128, rot, segmentsByType);
  if (!rotWalk) return null;

  let requiredOriginZ = -Infinity;
  for (let i = 0; i < td6.trackElements.length; i++) {
    const el = td6.trackElements[i];
    const tc = rotWalk.trackCalls[i];
    const seg = segmentsByType.get(el.type);
    if (!tc || !seg) {
      return null;
    }
    for (const seq of seg.elements) {
      const seqOff = rotateCoordsXY(seq.x, seq.y, tc.direction & 3);
      const tx = site.x + Math.floor((tc.x + seqOff.x) / 32) - 20;
      const ty = site.y + Math.floor((tc.y + seqOff.y) / 32) - 20;
      const t = grid.get(tx, ty);
      if (!t || !t.owned) {
        return null;
      }
      const req = getEffectiveGroundZ(t) - ((tc.z - 128) + seq.z);
      if (req > requiredOriginZ) requiredOriginZ = req;
    }
  }
  if (!Number.isFinite(requiredOriginZ)) return null;

  const rotEntSpec = rotWalk.entrances.find((e) => !e.isExit);
  const rotExitSpec = rotWalk.entrances.find((e) => e.isExit);
  if (!rotEntSpec || !rotExitSpec) return null;

  const entDx = Math.floor(rotEntSpec.x / 32) - 20;
  const entDy = Math.floor(rotEntSpec.y / 32) - 20;
  const exitDx = Math.floor(rotExitSpec.x / 32) - 20;
  const exitDy = Math.floor(rotExitSpec.y / 32) - 20;
  const entTileCoords = { x: site.x + entDx, y: site.y + entDy };
  const exitTileCoords = { x: site.x + exitDx, y: site.y + exitDy };

  const entGroundTile = grid.get(entTileCoords.x, entTileCoords.y);
  const exitGroundTile = grid.get(exitTileCoords.x, exitTileCoords.y);
  if (
    !entGroundTile ||
    !entGroundTile.owned ||
    !exitGroundTile ||
    !exitGroundTile.owned ||
    !grid.isClearForBuilding(entTileCoords.x, entTileCoords.y, true) ||
    !grid.isClearForBuilding(exitTileCoords.x, exitTileCoords.y, true)
  ) {
    return null;
  }

  requiredOriginZ = Math.max(
    requiredOriginZ,
    getEffectiveGroundZ(entGroundTile) - (rotEntSpec.z - 128),
    getEffectiveGroundZ(exitGroundTile) - (rotExitSpec.z - 128),
  );

  let minOriginZ = Math.ceil(requiredOriginZ / 8) * 8;
  // Align entrance height parity (mod 16) to ground surface parity so 16-unit footpaths can connect cleanly.
  const targetParity = ((entGroundTile.surfaceZ % 16) + 16) % 16;
  const entRelZ = rotEntSpec.z - 128;
  if ((((minOriginZ + entRelZ) % 16) + 16) % 16 !== targetParity) {
    minOriginZ += 8;
  }

  for (const zOffset of [0, 16, 32]) {
    const originZ = minOriginZ + zOffset;
    const walked = buildWalkedTd6(td6, site.x, site.y, originZ, rot, segmentsByType);
    if (!walked) continue;

    const entranceSpec = walked.entrances.find((e) => !e.isExit);
    const exitSpec = walked.entrances.find((e) => e.isExit);
    if (!entranceSpec || !exitSpec) continue;

    if (
      entranceSpec.z - entGroundTile.surfaceZ > 64 ||
      exitSpec.z - exitGroundTile.surfaceZ > 64
    ) {
      continue;
    }

    const entTile = { x: Math.floor(entranceSpec.x / 32), y: Math.floor(entranceSpec.y / 32) };
    const exitTile = { x: Math.floor(exitSpec.x / 32), y: Math.floor(exitSpec.y / 32) };

    const entOutDir = (entranceSpec.direction + 2) & 3;
    const exitOutDir = (exitSpec.direction + 2) & 3;
    if (
      grid.hasWallBetween(entTile.x, entTile.y, entOutDir) ||
      grid.hasWallBetween(exitTile.x, exitTile.y, exitOutDir)
    ) {
      continue;
    }

    const entDelta = DIR_DELTAS.find((d) => d.dir === entOutDir)!;
    const qStart: PathEndpoint = {
      x: entTile.x + entDelta.dx,
      y: entTile.y + entDelta.dy,
      z: entranceSpec.z,
      fromDir: entOutDir,
    };

    const exitDelta = DIR_DELTAS.find((d) => d.dir === exitOutDir)!;
    const eStart: PathEndpoint = {
      x: exitTile.x + exitDelta.dx,
      y: exitTile.y + exitDelta.dy,
      z: exitSpec.z,
      fromDir: exitOutDir,
    };

    // Use 3D track Z intervals so queues/exits can bridge over low track loops or walk under elevated tracks.
    const trackZIntervals = buildTd6TrackZIntervals(td6, walked, segmentsByType);
    const blockedForExit = new Set<string>([
      `${entTile.x},${entTile.y}`,
      `${exitTile.x},${exitTile.y}`,
      `${qStart.x},${qStart.y}`,
    ]);
    const exitPath = findPath(grid, eStart, [], {
      isQueue: false,
      connectToAnyExistingPath: true,
      blockedTiles: blockedForExit,
      blockedZIntervals: trackZIntervals,
      maxIterations: 2500,
    });
    if (!exitPath) continue;

    const gridAfterExit = grid.withSimulatedPaths(pathToSimulatedSteps(exitPath));
    const blockedForQueue = new Set<string>([
      `${entTile.x},${entTile.y}`,
      `${exitTile.x},${exitTile.y}`,
    ]);
    const queue = findPath(gridAfterExit, qStart, [], {
      isQueue: true,
      connectToAnyExistingPath: true,
      blockedTiles: blockedForQueue,
      blockedZIntervals: trackZIntervals,
      maxIterations: 2500,
    });
    if (!queue) continue;

    return {
      originZ,
      minOriginZ,
      walked,
      exitPath,
      queue,
      entTile,
      exitTile,
    };
  }

  return null;
}

function formatErrorResult(res: EngineActionResult | undefined): string | undefined {
  if (!res || res.ok) return undefined;
  for (const cand of [res.exception, res.errorMessage, res.errorTitle]) {
    if (typeof cand === "string" && cand.trim().length > 0) {
      return cand.trim();
    }
  }
  return `error ${res.error}`;
}

function formatTenthsDollars(tenths: number): string {
  const dollars = tenths / 10;
  return `$${Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2)}`;
}

/**
 * Places a parsed `.td6` prebuilt coaster onto the map, builds its entrance/exit
 * huts, connects queue and exit paths, configures trains, opens it, and rolls back on failure.
 */
export async function placeTd6Design(opts: {
  client: IpcClient;
  grid: TileGrid;
  td6: ParsedTd6;
  rideItem: InventedRideInfo;
  segmentsByType: Map<number, TrackSegmentInfo>;
  existingRides: RideSummary[];
  pathStyle: FootpathStyleConfig;
  customName?: string;
  priceOverride?: number;
  preferredSite?: { x: number; y: number; rotation?: number };
  animateBuild?: boolean;
}): Promise<PlacementOutcome> {
  const { client, grid, td6, rideItem, segmentsByType, existingRides, pathStyle } = opts;

  // Build relative footprint mask at rotation 0 first so findCandidateSites can scan quickly.
  const baseWalk = buildWalkedTd6(td6, 20, 20, 128, 0, segmentsByType);
  if (!baseWalk || baseWalk.entrances.length < 2) {
    return {
      ok: false,
      cost: 0,
      queueTiles: 0,
      exitTiles: 0,
      error: `TD6 "${td6.name}" contains unsupported track segments or missing entrances`,
    };
  }

  const snap = await client.getSnapshot();
  const currentCash = snap.cash;
  let lastError: string | undefined;

  const rotations = [0, 1, 2, 3];
  if (opts.preferredSite?.rotation !== undefined) {
    const prefRot = opts.preferredSite.rotation & 3;
    rotations.splice(rotations.indexOf(prefRot), 1);
    rotations.unshift(prefRot);
  }

  for (const rot of rotations) {
    const rotWalk = buildWalkedTd6(td6, 20, 20, 128, rot, segmentsByType);
    if (!rotWalk) continue;

    const foundCandidates = findCandidateSites(grid, {
      width: 1,
      height: 1,
      tileMask: rotWalk.occupiedMask,
      existingRides,
      rideType: rideItem.rideType,
      maxPathDistance: 16,
      limit: 12,
      minSpacing: 6,
      requireFlat: false,
    });

    const candidates = [...foundCandidates];
    if (
      opts.preferredSite &&
      (opts.preferredSite.rotation === undefined || (opts.preferredSite.rotation & 3) === rot)
    ) {
      const prefIdx = candidates.findIndex(
        (c) => c.x === opts.preferredSite!.x && c.y === opts.preferredSite!.y,
      );
      if (prefIdx > 0) {
        const [pref] = candidates.splice(prefIdx, 1);
        candidates.unshift(pref);
      } else if (prefIdx === -1) {
        const footprint = rotWalk.occupiedMask.map((m) => ({
          x: opts.preferredSite!.x + m.dx,
          y: opts.preferredSite!.y + m.dy,
        }));
        if (footprint.every((ft) => grid.isClearForBuilding(ft.x, ft.y, true))) {
          const centerTile = grid.get(opts.preferredSite.x, opts.preferredSite.y);
          candidates.unshift({
            x: opts.preferredSite.x,
            y: opts.preferredSite.y,
            baseZ: centerTile?.surfaceZ ?? 112,
            score: 1000,
            nearestPathDist: 1,
            nearestPathZ: centerTile?.surfaceZ ?? 112,
            tiles: footprint,
          });
        }
      }
    }

    for (const site of candidates) {
      const plan = planTd6AtSite(grid, td6, site, rot, segmentsByType);
      if (!plan) continue;
      const { walked, exitPath, queue } = plan;

      const createRes = await client.executeBatch([
        {
          action: "ridecreate",
          args: {
            rideType: rideItem.rideType,
            rideObject: rideItem.objectIndex,
            entranceObject: 0,
            colour1: 0,
            colour2: 0,
            inspectionInterval: 2,
          },
        },
      ]);

      const rideId = createRes.results[0]?.data?.ride;
      if (!createRes.results[0]?.ok || typeof rideId !== "number") {
        continue;
      }

      let totalCost = createRes.results[0].cost;
      const calls: EngineActionCall[] = [];

      for (const tc of walked.trackCalls) {
        calls.push({
          action: "trackplace",
          args: {
            x: tc.x,
            y: tc.y,
            z: tc.z,
            direction: tc.direction,
            ride: rideId,
            trackType: tc.trackType,
            rideType: rideItem.rideType,
            brakeSpeed: tc.brakeSpeed,
            colour: tc.colourScheme,
            seatRotation: tc.seatRotation,
            trackPlaceFlags: tc.trackPlaceFlags,
            isFromTrackDesign: true,
          },
        });
      }

      for (const ent of walked.entrances) {
        calls.push({
          action: "rideentranceexitplace",
          args: {
            x: ent.x,
            y: ent.y,
            direction: ent.direction,
            ride: rideId,
            station: 0,
            isExit: ent.isExit,
          },
        });
      }

      if (td6.numberOfTrains > 0 && td6.numberOfCarsPerTrain > 0) {
        calls.push(
          {
            action: "ridesetvehicle",
            args: { ride: rideId, type: 0, value: td6.numberOfTrains, colour: 0 },
          },
          {
            action: "ridesetvehicle",
            args: { ride: rideId, type: 1, value: td6.numberOfCarsPerTrain, colour: 0 },
          },
        );
      }

      calls.push(...pathToActionCalls(exitPath, pathStyle));
      calls.push(...pathToActionCalls(queue, pathStyle));

      calls.push({
        action: "ridesetname",
        args: { ride: rideId, name: opts.customName ?? td6.name },
      });

      const price = opts.priceOverride ?? Math.max(20, Math.round(td6.excitement / 15));
      calls.push({
        action: "ridesetprice",
        args: { ride: rideId, price, isPrimaryPrice: true },
      });

      calls.push({
        action: "ridesetstatus",
        args: { ride: rideId, status: 1 },
      });

      // Dry-run track + footpath placements before committing to catch terrain/obstruction or cash failures cleanly.
      const dryCalls = calls.filter(
        (c) => c.action === "trackplace" || c.action === "footpathplace",
      );
      if (dryCalls.length > 0) {
        const dryRes = await client.queryBatch(dryCalls);
        const failedDry = dryRes.results.find((r) => !r.ok);
        if (failedDry) {
          lastError = formatErrorResult(failedDry) ?? lastError;
          await client.executeBatch([{ action: "ridedemolish", args: { ride: rideId, modifyType: 0 } }], false);
          continue;
        }
        const dryCost = dryRes.results.reduce((sum, r) => sum + (r.cost ?? 0), 0);
        const estimatedTotal = totalCost + dryCost + 200;
        if (dryCost > 0 && estimatedTotal > currentCash) {
          lastError = `Not enough cash for "${td6.name}" (needs ~${formatTenthsDollars(estimatedTotal)}, have ${formatTenthsDollars(currentCash)})`;
          await client.executeBatch([{ action: "ridedemolish", args: { ride: rideId, modifyType: 0 } }], false);
          continue;
        }
      }

      const stepDelayMs = computeAnimationStepDelay(calls.length, opts.animateBuild);
      const execRes = await client.executeBatch(calls, true, stepDelayMs);
      for (const r of execRes.results) {
        totalCost += r.cost;
      }

      if (execRes.completedCount === calls.length) {
        return {
          ok: true,
          rideId,
          name: opts.customName ?? td6.name,
          cost: totalCost,
          queueTiles: queue.length,
          exitTiles: exitPath.length,
        };
      }

      lastError = formatErrorResult(execRes.results.find((r) => !r.ok)) ?? lastError;
      await rollbackPlacedBuild(client, rideId, calls, execRes.results);
    }
  }

  return {
    ok: false,
    cost: 0,
    queueTiles: 0,
    exitTiles: 0,
    error: lastError ?? `Could not place TD6 "${td6.name}" at any valid site`,
  };
}
