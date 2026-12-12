import {
  CLEARANCE_Z,
  DIR_DELTAS,
  FOOTPATH_DIRECTION_AUTO,
  FootpathConstructFlag,
  LAND_STEP_Z,
  reverseDir,
  tileToWorld,
  type EngineActionCall,
} from "@neuro-coaster/protocol";
import { groundTopZ, type SimulatedPathStep, type TileGrid } from "../world/tile-grid.ts";

export interface PathEndpoint {
  x: number;
  y: number;
  z: number;
  /** Optional required approach direction from this endpoint into the next tile. */
  direction?: number;
  /** Optional direction stepping OUT of an adjacent ride entrance/exit hut into this start tile. */
  fromDir?: number;
}

export interface PlannedPathTile {
  x: number;
  y: number;
  baseZ: number;
  exitZ: number;
  slopeType: 0 | 1;
  slopeDirection: number;
  isQueue: boolean;
}

export interface ZInterval {
  lowZ: number;
  highZ: number;
}

export interface PathPlanOptions {
  isQueue: boolean;
  /** Existing path tiles are treated as valid goal targets when `targets` is omitted. */
  connectToAnyExistingPath?: boolean;
  /** Maximum elevated height above surfaceZ in Z units (default 64 = 4 land steps). */
  maxHeightAboveSurface?: number;
  /** Avoid creating 2x2 wide regular paths (default true). */
  forbidWidePaths?: boolean;
  /** Optional set of "x,y" tile keys blocked at all Z heights (e.g., ride entrance/exit huts). */
  blockedTiles?: Set<string>;
  /** Optional 3D per-tile vertical intervals blocked (e.g., ride track elements allowing bridges/underpasses). */
  blockedZIntervals?: Map<string, ZInterval[]>;
  /** When true, requires `start` tile to be a flat (non-sloped) path tile (e.g., walk-up stall front). */
  requireFlatStart?: boolean;
  /** Allow the first ramp from a dock to start exactly at water level. */
  dockStart?: boolean;
  /** When true, allows 0-tile queue if entrance doorstep is already an existing reachable regular footpath. */
  allowDirectQueueConnection?: boolean;
  maxIterations?: number;
}

export interface FootpathStyleConfig {
  surfaceObject: number;
  queueSurfaceObject?: number;
  railingsObject: number;
  isLegacyPathObject: boolean;
}

interface SearchNode {
  key: string;
  x: number;
  y: number;
  /** Current walking surface height at the node (tile exit height). */
  z: number;
  /** Non-null after placing a sloped tile: next step MUST continue straight in this direction. */
  requiredDir: number | null;
  g: number;
  f: number;
  parentKey: string | null;
  placedTile: PlannedPathTile | null;
}

const LAND_STEP = LAND_STEP_Z;
export const DEFAULT_PATH_HEIGHT = 64;

/**
 * Computes the effective path height of an existing footpath tile when approached from `fromDir`.
 * Returns null if the existing tile cannot connect cleanly from that side.
 */
function canConnectToExistingPath(
  tile: NonNullable<ReturnType<TileGrid["get"]>>,
  curZ: number,
  moveDir: number,
  isQueue: boolean,
): boolean {
  if (!tile.hasPath) return false;
  if (isQueue && tile.pathIsQueue) return false;
  if (!isQueue && tile.pathIsQueue) return false;

  if (tile.pathSlopeDir === null) {
    return tile.pathZ === curZ;
  }
  // If sloped, its low edge (at pathZ) faces reverseDir(pathSlopeDir),
  // and its high edge (at pathZ + 16) faces pathSlopeDir.
  if (moveDir === tile.pathSlopeDir && tile.pathZ === curZ) {
    return true;
  }
  if (moveDir === reverseDir(tile.pathSlopeDir) && tile.pathZ + LAND_STEP === curZ) {
    return true;
  }
  return false;
}

function hasAdjacentQueue(
  grid: TileGrid,
  tx: number,
  ty: number,
  baseZ: number,
  exitZ: number,
): boolean {
  for (const { dx, dy } of DIR_DELTAS) {
    const nb = grid.get(tx + dx, ty + dy);
    if (!nb?.hasPath) continue;
    for (const layer of nb.upperPaths ? [nb, ...nb.upperPaths] : [nb]) {
      if (layer.pathIsQueue &&
          (Math.abs(layer.pathZ - baseZ) <= LAND_STEP || Math.abs(layer.pathZ - exitZ) <= LAND_STEP)) return true;
    }
  }
  return false;
}

function touchesNonParentAncestor(
  nodes: Map<string, SearchNode>,
  current: SearchNode,
  nx: number,
  ny: number,
  baseZ: number,
  exitZ: number,
  sloped: boolean,
  avoidAdjacent: boolean,
): boolean {
  let ancKey = current.parentKey;
  while (ancKey) {
    const anc = nodes.get(ancKey);
    if (!anc) break;
    const manhattan = Math.abs(anc.x - nx) + Math.abs(anc.y - ny);
    // A path can double back to a different search state on the same
    // tile. Independent placement queries cannot detect this collision.
    if (manhattan === 0) {
      const earlier = anc.placedTile;
      const earlierZ = earlier?.baseZ ?? anc.z;
      const earlierTop = earlierZ + CLEARANCE_Z + (earlier?.slopeType ? LAND_STEP : 0);
      if (baseZ < earlierTop && earlierZ < baseZ + CLEARANCE_Z + (sloped ? LAND_STEP : 0)) return true;
    }
    if (!avoidAdjacent || manhattan > 1) {
      ancKey = anc.parentKey;
      continue;
    }
    const ancLowZ = anc.placedTile ? anc.placedTile.baseZ : anc.z;
    const ancHighZ = anc.placedTile ? anc.placedTile.exitZ : anc.z;
    if (
      Math.abs(ancLowZ - baseZ) <= LAND_STEP ||
        Math.abs(ancHighZ - baseZ) <= LAND_STEP ||
        Math.abs(ancLowZ - exitZ) <= LAND_STEP ||
        Math.abs(ancHighZ - exitZ) <= LAND_STEP
    ) {
      return true;
    }
    ancKey = anc.parentKey;
  }
  return false;
}

function overlapsBlockedZ(
  blockedZIntervals: Map<string, ZInterval[]> | undefined,
  tx: number,
  ty: number,
  pathLowZ: number,
  pathHighZ: number,
): boolean {
  const intervals = blockedZIntervals?.get(`${tx},${ty}`);
  if (!intervals) return false;
  for (const iv of intervals) {
    if (pathLowZ < iv.highZ && pathHighZ > iv.lowZ) {
      return true;
    }
  }
  return false;
}

// OpenRCT2 Footpath.cpp kDefaultPathSlope, indexed here by uphill direction.
// A ramp can follow a full edge slope at surfaceZ without raising the land.
const RAMP_TERRAIN = [12, 9, 3, 6] as const;

function pathTop(tile: NonNullable<ReturnType<TileGrid["get"]>>): number {
  return tile.pathZ + CLEARANCE_Z + (tile.pathSlopeDir === null ? 0 : LAND_STEP);
}

function canSupportPathAt(
  grid: TileGrid,
  tx: number,
  ty: number,
  baseZ: number,
  exitZ: number,
  uphillDir: number | null,
  isQueue: boolean,
  maxHeightAboveSurface: number,
  forbidWidePaths: boolean,
  blockedTiles?: Set<string>,
  blockedZIntervals?: Map<string, ZInterval[]>,
  dockRamp = false,
): boolean {
  const tile = grid.get(tx, ty);
  if (!tile || !tile.owned) return false;
  if (blockedTiles?.has(`${tx},${ty}`)) return false;
  if (tile.hasEntrance || tile.hasScenery) return false;
  if (tile.hasPath && (!isQueue || baseZ < pathTop(tile))) return false;
  if (tile.hasTrack && (!tile.spans || tile.spans.length === 0)) return false;

  const sloped = uphillDir !== null;
  const pathLowZ = baseZ;
  const pathHighZ = baseZ + (sloped ? CLEARANCE_Z + LAND_STEP : CLEARANCE_Z);
  if ((tile.hasPath || tile.hasTrack) && !grid.isZRangeFree(tx, ty, pathLowZ, pathHighZ)) {
    return false;
  }
  if (overlapsBlockedZ(blockedZIntervals, tx, ty, pathLowZ, pathHighZ)) {
    return false;
  }

  // Only the first ramp out of a boat station can touch the water surface.
  const waterClearance = tile.waterHeight > 0 ? tile.waterHeight + (dockRamp ? 0 : LAND_STEP) : 0;
  const followsTerrain = sloped && tile.slope === RAMP_TERRAIN[uphillDir];
  if (baseZ < Math.max(followsTerrain ? tile.surfaceZ : groundTopZ(tile), waterClearance)) return false;
  const maxTileZ = sloped ? baseZ + LAND_STEP : baseZ;
  if (maxTileZ - tile.surfaceZ > maxHeightAboveSurface) return false;

  // Forbid any regular path bordering an existing queue tile, and forbid queues bordering another queue.
  if (hasAdjacentQueue(grid, tx, ty, baseZ, exitZ)) {
    return false;
  }

  if (!isQueue && forbidWidePaths && grid.wouldCreateWidePath(tx, ty, baseZ)) {
    return false;
  }
  return true;
}

// The reachable path list is replaced when the grid changes. Share one
// horizontal distance field across site searches against the same map.
const accessDistances = new WeakMap<ReturnType<TileGrid["getReachablePathTiles"]>, Int32Array>();

export function distancesToPaths(grid: TileGrid): Int32Array {
  const paths = grid.getReachablePathTiles();
  const cached = accessDistances.get(paths);
  if (cached) return cached;
  const distances = new Int32Array(grid.width * grid.height).fill(-1);
  const queue = paths.slice();
  for (const t of paths) distances[t.y * grid.width + t.x] = 0;
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i]!;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const next = grid.get(t.x + dx, t.y + dy);
      if (!next?.owned || next.hasPath || next.hasEntrance || next.hasScenery) continue;
      const index = next.y * grid.width + next.x;
      if (distances[index] !== -1 || grid.hasWallBetween(t.x, t.y, dir)) continue;
      if (t.hasPath) {
        if (t.pathSlopeDir !== null && (dir & 1) !== (t.pathSlopeDir & 1)) continue;
        const z = t.pathZ + (dir === t.pathSlopeDir ? LAND_STEP : 0);
        if (z < next.surfaceZ || z > next.surfaceZ + DEFAULT_PATH_HEIGHT) continue;
      }
      distances[index] = distances[t.y * grid.width + t.x]! + 1;
      queue.push(next);
    }
  }
  accessDistances.set(paths, distances);
  return distances;
}

/**
 * Keep the ordinary route as a fallback. Search for a longer run
 * with turns on level tiles and ramps towards the original goal height.
 * Branches reaching the same tile can have different usable neighbours.
 */
export function findQueue(
  grid: TileGrid,
  start: PathEndpoint,
  target: number,
  options: Omit<PathPlanOptions, "isQueue" | "connectToAnyExistingPath">,
): PlannedPathTile[] | null {
  const direct = findPath(grid, start, [], { ...options, isQueue: true, connectToAnyExistingPath: true });
  if (!direct || direct.length === 0 || direct.length >= target) return direct;
  const height = options.maxHeightAboveSurface ?? DEFAULT_PATH_HEIGHT;
  const goalZ = direct.at(-1)!.exitZ;
  // A raised station can often fit the extra queue before descending.
  // Preserve a forced first ramp (for example a dock on the water).
  const first = direct[0]!;
  const flatStart = first.slopeType && canSupportPathAt(grid, start.x, start.y, start.z, start.z,
    null, true, height, true, options.blockedTiles, options.blockedZIntervals);
  const route: PlannedPathTile[] = [flatStart
    ? { ...first, baseZ: start.z, exitZ: start.z, slopeType: 0, slopeDirection: 0 }
    : first];
  const paths = grid.getReachablePathTiles().filter(p =>
    Math.abs(p.pathZ - goalZ) <= LAND_STEP && Math.abs(p.x - start.x) + Math.abs(p.y - start.y) <= target + 1);
  if (!paths.length) return direct;
  let best: PlannedPathTile[] = direct;
  let budget = 320;
  let allowSidePaths = false;
  let allowBridge = false;

  function extend(requiredDir?: number): void {
    if (--budget < 0 || best.length === target) return;
    const last = route[route.length - 1]!;
    const z = last.exitZ;
    // Build from the midway to the hut. On flat tiles OpenRCT2 replaces a
    // temporary side connection to a regular path with the next queue edge
    // (FootpathDisconnectQueueFromPath). Ramps cannot shed that connection.
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if (requiredDir !== undefined && dir !== requiredDir) continue;
      const next = grid.get(last.x + dx, last.y + dy);
      if (!next?.hasPath || grid.hasWallBetween(last.x, last.y, dir) ||
          !canConnectToExistingPath(next, z, dir, true)) continue;
      if (z === goalZ && paths.includes(next) && (route.length >= target || route.length > best.length)) {
        best = route.slice();
      }
      if (!allowSidePaths || last.slopeType || next.pathSlopeDir !== null || !paths.includes(next)) return;
    }
    if (route.length >= target + 1 || best.length === target) return;
    const remaining = target + 1 - route.length;
    const moves = [];
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const x = last.x + dx, y = last.y + dy;
      if (requiredDir !== undefined && dir !== requiredDir) continue;
      if (grid.hasWallBetween(last.x, last.y, dir)) continue;
      if (route.some(p => p !== last && Math.abs(p.x - x) + Math.abs(p.y - y) <= 1)) continue;
      let distance = Infinity;
      for (const p of paths) distance = Math.min(distance, Math.abs(p.x - x) + Math.abs(p.y - y));
      if (distance > remaining) continue;
      const step = Math.sign(goalZ - z) * LAND_STEP;
      const rises = step ? [0, step] : [0];
      if (allowBridge && step <= 0) rises.push(LAND_STEP);
      for (const dz of rises) {
        const exitZ = z + dz;
        const baseZ = Math.min(z, exitZ);
        const up = dz === 0 ? null : dz > 0 ? dir : reverseDir(dir);
        if (Math.abs(exitZ - goalZ) > (remaining - 1) * LAND_STEP) continue;
        if (!canSupportPathAt(grid, x, y, baseZ, exitZ, up, true, height, true,
            options.blockedTiles, options.blockedZIntervals)) continue;
        const tile: PlannedPathTile = { x, y, baseZ, exitZ, slopeType: dz ? 1 : 0,
          slopeDirection: up ?? 0, isQueue: true };
        moves.push({ tile, distance, straight: dz ? dir : undefined });
      }
    }
    // Leave room to turn back towards the midway on the second half.
    moves.sort((a, b) => route.length * 2 < target ? b.distance - a.distance : a.distance - b.distance);
    for (const { tile, straight } of moves) {
      route.push(tile);
      extend(straight);
      route.pop();
    }
  }
  const initialDirection = route[0]!.slopeType ? start.fromDir : start.direction;
  extend(initialDirection);
  if (best.length < target) {
    allowSidePaths = true;
    budget = 320;
    extend(initialDirection);
  }
  if (best.length < target && target >= 5) {
    // Try a climbing approach even from a level doorstep. A slope must
    // continue straight, and its full clearance is tested on every tile.
    allowBridge = true;
    budget = 600;
    if (start.fromDir !== undefined && !options.requireFlatStart &&
        canSupportPathAt(grid, start.x, start.y, start.z, start.z + LAND_STEP, start.fromDir,
          true, height, true, options.blockedTiles, options.blockedZIntervals)) {
      route[0] = { ...first, baseZ: start.z, exitZ: start.z + LAND_STEP,
        slopeType: 1, slopeDirection: start.fromDir };
      extend(start.fromDir);
    }
    route[0] = first;
    extend(first.slopeType ? start.fromDir : start.direction);
  }
  return best;
}

/**
 * Terrain-aware 3D A* pathfinder on `TileGrid`.
 * Plans a path from `start` (e.g., tile adjacent to ride entrance/exit) to `targets`
 * or any existing regular footpath network tile.
 */
export function findPath(
  grid: TileGrid,
  start: PathEndpoint,
  targets: PathEndpoint[],
  options: PathPlanOptions,
): PlannedPathTile[] | null {
  const maxHeightAboveSurface = options.maxHeightAboveSurface ?? DEFAULT_PATH_HEIGHT;
  const forbidWidePaths = options.forbidWidePaths ?? true;
  const maxIterations = options.maxIterations ?? 6000;

  const targetMap = new Map<string, PathEndpoint>();
  for (const t of targets) {
    targetMap.set(`${t.x},${t.y},${t.z}`, t);
  }

  const existingPaths = options.connectToAnyExistingPath ? grid.getReachablePathTiles() : [];
  const reachableSet = new Set(existingPaths.map((p) => `${p.x},${p.y}`));
  const heuristicTargets = targets.length > 0 ? targets : existingPaths.map((p) => ({ x: p.x, y: p.y, z: p.pathZ }));
  if (heuristicTargets.length === 0) {
    return null;
  }

  if (start.fromDir !== undefined) {
    const startDelta = DIR_DELTAS.find((d) => d.dir === (start.fromDir! & 3));
    if (startDelta && grid.hasWallBetween(start.x - startDelta.dx, start.y - startDelta.dy, start.fromDir)) {
      return null;
    }
  }

  // A nearby path behind a wall can draw the entire search into a dead end.
  // Weight the walkable distance for long detours. The 3D search still checks
  // every tile, slope, turn and connection before accepting a route.
  const guidance = !options.isQueue && existingPaths.length && !targets.length &&
    maxHeightAboveSurface === DEFAULT_PATH_HEIGHT ? distancesToPaths(grid) : null;
  const distance = guidance?.[start.y * grid.width + start.x];
  if (distance === -1 && !grid.get(start.x, start.y)?.hasPath) return null;
  const detour = guidance && distance !== undefined && (options.dockStart || distance > 16);
  const heuristic = (x: number, y: number, z: number): number => {
    if (detour) {
      const steps = guidance[y * grid.width + x]!;
      if (steps >= 0) return 2.5 * steps;
    }
    let best = Infinity;
    for (const t of heuristicTargets) {
      const dist = Math.abs(t.x - x) + Math.abs(t.y - y) + Math.abs(t.z - z) / LAND_STEP;
      if (dist < best) best = dist;
    }
    return best;
  };

  // Start tile itself may need to be placed (if empty) or already be a target/path.
  const open = new Map<string, SearchNode>();
  const closed = new Set<string>();
  const nodes = new Map<string, SearchNode>();

  const startTile = grid.get(start.x, start.y);
  if (!startTile || !startTile.owned) return null;

  const initNodes: SearchNode[] = [];
  if (startTile.hasPath && !(options.isQueue && start.z >= pathTop(startTile))) {
    if (options.isQueue && !options.allowDirectQueueConnection) {
      return null;
    }
    if (!startTile.pathIsQueue && options.connectToAnyExistingPath) {
      if (!reachableSet.has(`${start.x},${start.y}`)) {
        return null;
      }
      const connectsFromHut = options.requireFlatStart
        ? startTile.pathSlopeDir === null && startTile.pathZ === start.z
        : start.fromDir !== undefined
          ? canConnectToExistingPath(startTile, start.z, start.fromDir, false)
          : startTile.pathSlopeDir === null && startTile.pathZ === start.z;
      if (connectsFromHut) {
        return [];
      }
      return null;
    }
    if (
      startTile.pathZ !== start.z ||
      startTile.pathIsQueue ||
      (options.requireFlatStart && startTile.pathSlopeDir !== null)
    ) {
      return null;
    }
    const key = `${start.x},${start.y},${start.z},-1`;
    initNodes.push({
      key,
      x: start.x,
      y: start.y,
      z: start.z,
      requiredDir: null,
      g: 0,
      f: heuristic(start.x, start.y, start.z),
      parentKey: null,
      placedTile: null,
    });
  } else {
    if (
      canSupportPathAt(
        grid,
        start.x,
        start.y,
        start.z,
        start.z,
        null,
        options.isQueue,
        maxHeightAboveSurface,
        forbidWidePaths,
        options.blockedTiles,
        options.blockedZIntervals,
      )
    ) {
      const key = `${start.x},${start.y},${start.z},-1`;
      initNodes.push({
        key,
        x: start.x,
        y: start.y,
        z: start.z,
        requiredDir: null,
        g: 1,
        f: 1 + heuristic(start.x, start.y, start.z),
        parentKey: null,
        placedTile: {
          x: start.x,
          y: start.y,
          baseZ: start.z,
          exitZ: start.z,
          slopeType: 0,
          slopeDirection: 0,
          isQueue: options.isQueue,
        },
      });
    }

    if (
      !options.requireFlatStart && start.fromDir !== undefined &&
      canSupportPathAt(
        grid, start.x, start.y, start.z, start.z + LAND_STEP, start.fromDir,
        options.isQueue, maxHeightAboveSurface, forbidWidePaths,
        options.blockedTiles, options.blockedZIntervals, options.dockStart && startTile.waterHeight === start.z,
      )
    ) {
      const exitZ = start.z + LAND_STEP;
      const requiredDir = start.fromDir;
      initNodes.push({
        key: `${start.x},${start.y},${exitZ},${requiredDir}`,
        x: start.x, y: start.y, z: exitZ, requiredDir,
        g: 2.2, f: 2.2 + heuristic(start.x, start.y, exitZ), parentKey: null,
        placedTile: {
          x: start.x, y: start.y, baseZ: start.z, exitZ, slopeType: 1,
          slopeDirection: requiredDir, isQueue: options.isQueue,
        },
      });
    }

    if (
      !options.requireFlatStart &&
      start.fromDir !== undefined &&
      canSupportPathAt(
        grid,
        start.x,
        start.y,
        start.z - LAND_STEP,
        start.z - LAND_STEP,
        reverseDir(start.fromDir),
        options.isQueue,
        maxHeightAboveSurface,
        forbidWidePaths,
        options.blockedTiles,
        options.blockedZIntervals,
      )
    ) {
      const exitZ = start.z - LAND_STEP;
      const reqDir = start.fromDir;
      const key = `${start.x},${start.y},${exitZ},${reqDir}`;
      initNodes.push({
        key,
        x: start.x,
        y: start.y,
        z: exitZ,
        requiredDir: reqDir,
        g: 2.2,
        f: 2.2 + heuristic(start.x, start.y, exitZ),
        parentKey: null,
        placedTile: {
          x: start.x,
          y: start.y,
          baseZ: exitZ,
          exitZ,
          slopeType: 1,
          slopeDirection: reverseDir(reqDir),
          isQueue: options.isQueue,
        },
      });
    }

    if (initNodes.length === 0) {
      return null;
    }
  }

  for (const n of initNodes) {
    open.set(n.key, n);
    nodes.set(n.key, n);
  }

  let iterations = 0;
  while (open.size > 0 && iterations < maxIterations) {
    iterations++;

    let current: SearchNode | null = null;
    for (const candidate of open.values()) {
      if (!current || candidate.f < current.f) {
        current = candidate;
      }
    }
    if (!current) break;
    open.delete(current.key);
    closed.add(current.key);

    // Goal check: reached explicit target OR adjacent to existing path if connectToAnyExistingPath.
    const posKey = `${current.x},${current.y},${current.z}`;
    if (targetMap.has(posKey)) {
      return reconstructPath(nodes, current);
    }

    const dirs =
      current.requiredDir !== null
        ? DIR_DELTAS.filter((d) => d.dir === current.requiredDir)
        : current.parentKey === null && start.direction !== undefined
          ? DIR_DELTAS.filter((d) => d.dir === start.direction)
          : DIR_DELTAS;

    for (const { dx, dy, dir } of dirs) {
      if (grid.hasWallBetween(current.x, current.y, dir)) continue;
      const nx = current.x + dx;
      const ny = current.y + dy;
      const nb = grid.get(nx, ny);
      if (!nb) continue;

      if (nb.hasPath) {
        if (options.connectToAnyExistingPath && reachableSet.has(`${nx},${ny}`) &&
            canConnectToExistingPath(nb, current.z, dir, options.isQueue)) {
          return reconstructPath(nodes, current);
        }
        // A lower path is an obstacle in 3D, not a goal on this level.
        if (!options.isQueue || current.z < pathTop(nb)) continue;
      }

      // Candidate transitions into empty tile (nx, ny):
      // 1) Flat at z = current.z
      // 2) Uphill slope: baseZ = current.z, slopeDirection = dir, exitZ = current.z + 16
      // 3) Downhill slope: baseZ = current.z - 16, slopeDirection = reverseDir(dir), exitZ = current.z - 16
      const transitions: Array<{
        baseZ: number;
        exitZ: number;
        slopeType: 0 | 1;
        slopeDirection: number;
        stepCost: number;
      }> = [
        {
          baseZ: current.z,
          exitZ: current.z,
          slopeType: 0,
          slopeDirection: 0,
          stepCost: current.z > nb.surfaceZ ? 1.4 : 1.0,
        },
        {
          baseZ: current.z,
          exitZ: current.z + LAND_STEP,
          slopeType: 1,
          slopeDirection: dir,
          stepCost: 2.2,
        },
        {
          baseZ: current.z - LAND_STEP,
          exitZ: current.z - LAND_STEP,
          slopeType: 1,
          slopeDirection: reverseDir(dir),
          stepCost: 2.2,
        },
      ];

      for (const tr of transitions) {
        if (
          !canSupportPathAt(
            grid,
            nx,
            ny,
            tr.baseZ,
            tr.exitZ,
            tr.slopeType === 1 ? tr.slopeDirection : null,
            options.isQueue,
            maxHeightAboveSurface,
            forbidWidePaths,
            options.blockedTiles,
            options.blockedZIntervals,
          )
        ) {
          continue;
        }
        if (
          touchesNonParentAncestor(nodes, current, nx, ny, tr.baseZ, tr.exitZ, tr.slopeType === 1, options.isQueue || !!options.dockStart)
        ) {
          continue;
        }
        const nextRequiredDir = tr.slopeType === 1 ? dir : null;
        const nextKey = `${nx},${ny},${tr.exitZ},${nextRequiredDir ?? -1}`;
        if (closed.has(nextKey)) continue;

        const zIntervalPenalty =
          options.blockedZIntervals?.has(`${nx},${ny}`) || grid.get(nx, ny)?.hasTrack ? 0.8 : 0;
        const g = current.g + tr.stepCost + zIntervalPenalty;
        const existing = open.get(nextKey);
        if (!existing || g < existing.g) {
          const node: SearchNode = {
            key: nextKey,
            x: nx,
            y: ny,
            z: tr.exitZ,
            requiredDir: nextRequiredDir,
            g,
            f: g + heuristic(nx, ny, tr.exitZ),
            parentKey: current.key,
            placedTile: {
              x: nx,
              y: ny,
              baseZ: tr.baseZ,
              exitZ: tr.exitZ,
              slopeType: tr.slopeType,
              slopeDirection: tr.slopeDirection,
              isQueue: options.isQueue,
            },
          };
          open.set(nextKey, node);
          nodes.set(nextKey, node);
        }
      }
    }
  }

  return null;
}

function reconstructPath(nodes: Map<string, SearchNode>, endNode: SearchNode): PlannedPathTile[] {
  const path: PlannedPathTile[] = [];
  let cur: SearchNode | undefined = endNode;
  while (cur) {
    if (cur.placedTile) {
      path.push(cur.placedTile);
    }
    cur = cur.parentKey ? nodes.get(cur.parentKey) : undefined;
  }
  path.reverse();
  return path;
}

export function pathToSimulatedSteps(path: PlannedPathTile[]): SimulatedPathStep[] {
  return path.map((p) => ({
    x: p.x,
    y: p.y,
    z: p.baseZ,
    isQueue: p.isQueue,
    slopeDirection: p.slopeType === 1 ? p.slopeDirection : null,
  }));
}

export function pathTileToActionCall(p: PlannedPathTile, style: FootpathStyleConfig): EngineActionCall {
  const constructFlags =
    (p.isQueue ? FootpathConstructFlag.QUEUE : 0) |
    (style.isLegacyPathObject ? FootpathConstructFlag.LEGACY_PATH_OBJECT : 0);
  return {
    action: "footpathplace",
    args: {
      x: tileToWorld(p.x),
      y: tileToWorld(p.y),
      z: p.baseZ,
      direction: FOOTPATH_DIRECTION_AUTO,
      object: p.isQueue ? (style.queueSurfaceObject ?? style.surfaceObject) : style.surfaceObject,
      railingsObject: style.railingsObject,
      slopeType: p.slopeType,
      slopeDirection: p.slopeDirection,
      constructFlags,
    },
  };
}
