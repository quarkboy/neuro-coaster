import { DEFAULT_PATH_HEIGHT, pathCost, pathHeuristic } from "./path-scoring.ts";
export { DEFAULT_PATH_HEIGHT, distancesToPaths } from "./path-scoring.ts";
import {
  CLEARANCE_Z,
  DIR_DELTAS,
  FOOTPATH_DIRECTION_AUTO,
  FootpathConstructFlag,
  LAND_STEP_Z,
  reverseDir,
  tileToWorld,
  type EngineActionCall,
  type PathLayer,
} from "@neuro-coaster/protocol";
import { groundTopZ, terrainBand, volumeFree, type SimulatedPathStep, type TileGrid } from "../world/tile-grid.ts";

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
  /** Maximum elevated height above land or water in Z units (default 64 = 4 land steps). */
  maxHeightAboveSurface?: number;
  /** Avoid creating 2x2 wide regular paths (default true). */
  forbidWidePaths?: boolean;
  /** Optional set of "x,y" tile keys blocked at all Z heights (e.g., ride entrance/exit huts). */
  blockedTiles?: Set<string>;
  /** Optional 3D per-tile vertical intervals blocked (e.g., ride track elements allowing bridges/underpasses). */
  blockedZIntervals?: Map<string, ZInterval[]>;
  /** When true, requires `start` tile to be a flat (non-sloped) path tile (e.g., walk-up stall front). */
  requireFlatStart?: boolean;
  /** Require a level landing at an explicit destination. */
  requireFlatTarget?: boolean;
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

/**
 * Computes the effective path height of an existing footpath tile when approached from `fromDir`.
 * Returns null if the existing tile cannot connect cleanly from that side.
 */
function canConnectToExistingPath(
  tile: PathLayer,
  curZ: number,
  moveDir: number,
): boolean {
  if (tile.pathIsQueue) return false;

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

export function canSupportPathAt(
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
  if (!tile) return false;
  if (blockedTiles?.has(`${tx},${ty}`)) return false;
  if (tile.isParkEntrance || baseZ > 248 * 8) return false;

  const sloped = uphillDir !== null;
  const pathLowZ = baseZ;
  const pathHighZ = baseZ + (sloped ? CLEARANCE_Z + LAND_STEP : CLEARANCE_Z);
  if (!grid.permits(tile, pathLowZ, pathHighZ)) return false;
  const buried = pathHighZ <= tile.surfaceZ;
  if (!buried && (tile.hasEntrance || tile.hasScenery)) return false;
  if (tile.hasPath) {
    // Only a fully covered tunnel may pass under an existing path. Never
    // interpret a crossing at another height as a connection to the midway.
    const underpass = buried && pathHighZ <= tile.pathZ;
    if (!underpass && ((!isQueue && (tile.owned || !tile.hasRights)) || baseZ < pathTop(tile))) return false;
  }
  if (tile.hasTrack && !tile.spans?.some(s => s.kind === "track")) return false;
  if (buried && tile.hasEntrance && !tile.spans?.some(s => s.kind === "entrance")) return false;
  if (!volumeFree(tile, pathLowZ, pathHighZ)) return false;
  if (overlapsBlockedZ(blockedZIntervals, tx, ty, pathLowZ, pathHighZ)) {
    return false;
  }

  // Only the first ramp out of a boat station can touch the water surface.
  const waterClearance = tile.waterHeight > 0 ? tile.waterHeight + (dockRamp ? 0 : LAND_STEP) : 0;
  const followsTerrain = sloped && tile.slope === RAMP_TERRAIN[uphillDir];
  const floor = Math.max(followsTerrain ? tile.surfaceZ : groundTopZ(tile), waterClearance);
  if (terrainBand(tile, baseZ, pathHighZ, floor) === "blocked") return false;
  const maxTileZ = sloped ? baseZ + LAND_STEP : baseZ;
  if (maxTileZ - Math.max(tile.surfaceZ, tile.waterHeight) > maxHeightAboveSurface) return false;

  // Forbid any regular path bordering an existing queue tile, and forbid queues bordering another queue.
  if (hasAdjacentQueue(grid, tx, ty, baseZ, exitZ)) {
    return false;
  }

  if (!isQueue && forbidWidePaths && grid.wouldCreateWidePath(tx, ty, baseZ)) {
    return false;
  }
  return true;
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
    grid.permits(p, p.pathZ, pathTop(p)) && Math.abs(p.pathZ - goalZ) <= LAND_STEP && Math.abs(p.x - start.x) + Math.abs(p.y - start.y) <= target + 1);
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
      const cell = grid.get(last.x + dx, last.y + dy);
      if (!cell?.hasPath || grid.hasWallBetween(last.x, last.y, dir, z)) continue;
      const next = cell.upperPaths?.length
        ? paths.find(p => p.x === cell.x && p.y === cell.y && canConnectToExistingPath(p, z, dir)) ?? cell
        : cell;
      if (!canConnectToExistingPath(next, z, dir)) continue;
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
      if (grid.hasWallBetween(last.x, last.y, dir, z)) continue;
      if (route.some(p => p !== last && Math.abs(p.x - x) + Math.abs(p.y - y) <= 1)) continue;
      let distance = Infinity;
      for (const p of paths) distance = Math.min(distance, Math.abs(p.x - x) + Math.abs(p.y - y));
      if (distance > remaining) continue;
      const step = Math.sign(goalZ - z) * LAND_STEP;
      const rises = step ? [0, step] : [0];
      if (allowBridge && step <= 0) rises.push(LAND_STEP);
      if (allowBridge && step >= 0) rises.push(-LAND_STEP);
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

/** Slope direction always points uphill, including when walking downhill.
 * Keep the same tie-breaking order at the hut and in the rest of the search. */
function pathTransitions(z: number, dir: number, flatCost: number) {
  return [
    { baseZ: z, exitZ: z, slopeType: 0, slopeDirection: 0, stepCost: flatCost },
    { baseZ: z, exitZ: z + LAND_STEP, slopeType: 1, slopeDirection: dir, stepCost: 2.2 },
    { baseZ: z - LAND_STEP, exitZ: z - LAND_STEP, slopeType: 1, slopeDirection: reverseDir(dir), stepCost: 2.2 },
  ] as const;
}

/** null means blocked, an empty list means already connected at the doorstep. */
function startNodes(grid: TileGrid, start: PathEndpoint, options: PathPlanOptions,
  existingPaths: ReturnType<TileGrid["getReachablePathTiles"]>, reachableSet: ReadonlySet<string>,
  heuristic: ReturnType<typeof pathHeuristic>): SearchNode[] | null {
  const maxHeightAboveSurface = options.maxHeightAboveSurface ?? DEFAULT_PATH_HEIGHT;
  const forbidWidePaths = options.forbidWidePaths ?? true;
  const cell = grid.get(start.x, start.y);
  if (!cell || (!cell.owned && !cell.hasRights)) return null;
  const startTile = cell.upperPaths?.length
    ? existingPaths.find(p => p.x === start.x && p.y === start.y && p.pathZ === start.z) ?? cell
    : cell;

  const initNodes: SearchNode[] = [];
  if (startTile.hasPath && !((options.isQueue || (!cell.owned && cell.hasRights)) && start.z >= pathTop(startTile)) &&
      !(start.z + CLEARANCE_Z <= Math.min(startTile.surfaceZ, startTile.pathZ))) {
    if (options.isQueue && !options.allowDirectQueueConnection) {
      return null;
    }
    if (!startTile.pathIsQueue && options.connectToAnyExistingPath) {
      if (!reachableSet.has(`${start.x},${start.y},${startTile.pathZ}`)) {
        return null;
      }
      const connectsFromHut = options.requireFlatStart
        ? startTile.pathSlopeDir === null && startTile.pathZ === start.z
        : start.fromDir !== undefined
          ? canConnectToExistingPath(startTile, start.z, start.fromDir)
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
    const ramps = !options.requireFlatStart && start.fromDir !== undefined;
    for (const tr of pathTransitions(start.z, start.fromDir ?? 0, 1)) {
      if (tr.slopeType && !ramps) continue;
      const dockRamp = options.dockStart && startTile.waterHeight === start.z && tr.exitZ > start.z;
      if (!canSupportPathAt(
        grid, start.x, start.y, tr.baseZ, tr.exitZ, tr.slopeType ? tr.slopeDirection : null,
        options.isQueue, maxHeightAboveSurface, forbidWidePaths,
        options.blockedTiles, options.blockedZIntervals, dockRamp,
      )) continue;
      const requiredDir = tr.slopeType ? start.fromDir! : null;
      initNodes.push({
        key: `${start.x},${start.y},${tr.exitZ},${requiredDir ?? -1}`,
        x: start.x, y: start.y, z: tr.exitZ, requiredDir,
        g: tr.stepCost, f: tr.stepCost + heuristic(start.x, start.y, tr.exitZ), parentKey: null,
        placedTile: {
          x: start.x, y: start.y, baseZ: tr.baseZ, exitZ: tr.exitZ,
          slopeType: tr.slopeType, slopeDirection: tr.slopeDirection, isQueue: options.isQueue,
        },
      });
    }
    if (!initNodes.length) return null;
  }
  return initNodes;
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

  const existingPaths = options.connectToAnyExistingPath ? grid.getReachablePathTiles().filter(p =>
    p.owned || grid.permits(p, p.pathZ, pathTop(p))) : [];
  const reachableSet = new Set(existingPaths.map(p => `${p.x},${p.y},${p.pathZ}`));
  const heuristicTargets = targets.length > 0 ? targets : existingPaths.map((p) => ({ x: p.x, y: p.y, z: p.pathZ }));
  if (heuristicTargets.length === 0) {
    return null;
  }

  if (start.fromDir !== undefined) {
    const startDelta = DIR_DELTAS.find((d) => d.dir === (start.fromDir! & 3));
    if (startDelta && grid.hasWallBetween(start.x - startDelta.dx, start.y - startDelta.dy, start.fromDir, start.z)) {
      return null;
    }
  }

  const heuristic = pathHeuristic(grid, start, heuristicTargets, options, targets.length === 0);
  const initNodes = startNodes(grid, start, options, existingPaths, reachableSet, heuristic);
  if (initNodes === null) return null;
  if (!initNodes.length) return [];

  const open = new Map<string, SearchNode>();
  const closed = new Set<string>();
  const nodes = new Map<string, SearchNode>();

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
    if (targetMap.has(posKey) && (!options.requireFlatTarget || !current.placedTile?.slopeType)) {
      return reconstructPath(nodes, current);
    }

    const dirs =
      current.requiredDir !== null
        ? DIR_DELTAS.filter((d) => d.dir === current.requiredDir)
        : current.parentKey === null && start.direction !== undefined
          ? DIR_DELTAS.filter((d) => d.dir === start.direction)
          : DIR_DELTAS;

    for (const { dx, dy, dir } of dirs) {
      if (grid.hasWallBetween(current.x, current.y, dir, current.z)) continue;
      const nx = current.x + dx;
      const ny = current.y + dy;
      const nb = grid.get(nx, ny);
      if (!nb) continue;

      if (nb.hasPath) {
        const decks = nb.upperPaths?.length ? [nb, ...nb.upperPaths] : [nb];
        if (options.connectToAnyExistingPath && decks.some(layer =>
            reachableSet.has(`${nx},${ny},${layer.pathZ}`) &&
            canConnectToExistingPath(layer, current.z, dir))) {
          return reconstructPath(nodes, current);
        }
        // A lower path is an obstacle in 3D, not a goal on this level.
        if (current.z + CLEARANCE_Z > Math.min(nb.surfaceZ, nb.pathZ) &&
            ((!options.isQueue && (nb.owned || !nb.hasRights)) || current.z < pathTop(nb))) continue;
      }

      const transitions = pathTransitions(current.z, dir, current.z > nb.surfaceZ ? 1.4 : 1);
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

        const crossesTrack = options.blockedZIntervals?.has(`${nx},${ny}`) || nb.hasTrack;
        const g = pathCost(current.g, tr.stepCost, !!crossesTrack, tr.baseZ < nb.surfaceZ);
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
