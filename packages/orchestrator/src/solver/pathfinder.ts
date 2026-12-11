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
import type { SimulatedPathStep, TileGrid } from "../world/tile-grid.ts";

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
    if (!nb || !nb.hasPath || !nb.pathIsQueue) continue;
    if (Math.abs(nb.pathZ - baseZ) <= LAND_STEP || Math.abs(nb.pathZ - exitZ) <= LAND_STEP) {
      return true;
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
): boolean {
  let ancKey = current.parentKey;
  while (ancKey) {
    const anc = nodes.get(ancKey);
    if (!anc) break;
    const manhattan = Math.abs(anc.x - nx) + Math.abs(anc.y - ny);
    const ancLowZ = anc.placedTile ? anc.placedTile.baseZ : anc.z;
    const ancHighZ = anc.placedTile ? anc.placedTile.exitZ : anc.z;
    if (
      manhattan <= 1 &&
      (Math.abs(ancLowZ - baseZ) <= LAND_STEP ||
        Math.abs(ancHighZ - baseZ) <= LAND_STEP ||
        Math.abs(ancLowZ - exitZ) <= LAND_STEP ||
        Math.abs(ancHighZ - exitZ) <= LAND_STEP)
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

function canSupportPathAt(
  grid: TileGrid,
  tx: number,
  ty: number,
  baseZ: number,
  exitZ: number,
  slopeType: 0 | 1,
  isQueue: boolean,
  maxHeightAboveSurface: number,
  forbidWidePaths: boolean,
  blockedTiles?: Set<string>,
  blockedZIntervals?: Map<string, ZInterval[]>,
): boolean {
  const tile = grid.get(tx, ty);
  if (!tile || !tile.owned) return false;
  if (blockedTiles?.has(`${tx},${ty}`)) return false;
  if (tile.hasPath || tile.hasEntrance || tile.hasScenery) return false;
  if (tile.hasTrack && (!tile.spans || tile.spans.length === 0)) return false;

  const pathLowZ = baseZ;
  const pathHighZ = baseZ + (slopeType === 1 ? CLEARANCE_Z + LAND_STEP : CLEARANCE_Z);
  if (tile.hasTrack && !grid.isZRangeFree(tx, ty, pathLowZ, pathHighZ)) {
    return false;
  }
  if (overlapsBlockedZ(blockedZIntervals, tx, ty, pathLowZ, pathHighZ)) {
    return false;
  }

  const minZ = Math.max(tile.surfaceZ, tile.waterHeight > 0 ? tile.waterHeight + LAND_STEP : 0);
  // Diagonal double-sloped terrain rises by 32 Z units; standard slopes rise by 16 Z units.
  const effectiveGroundZ =
    (tile.slope & 0x10) !== 0
      ? minZ + 2 * LAND_STEP
      : tile.slope !== 0
        ? minZ + LAND_STEP
        : minZ;
  if (baseZ < effectiveGroundZ) return false;
  const maxTileZ = slopeType === 1 ? baseZ + LAND_STEP : baseZ;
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
  const maxHeightAboveSurface = options.maxHeightAboveSurface ?? 64;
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

  const heuristic = (x: number, y: number, z: number): number => {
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
  if (startTile.hasPath) {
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
        0,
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
      !options.requireFlatStart &&
      start.fromDir !== undefined &&
      canSupportPathAt(
        grid,
        start.x,
        start.y,
        start.z - LAND_STEP,
        start.z - LAND_STEP,
        1,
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
        if (options.connectToAnyExistingPath && !reachableSet.has(`${nx},${ny}`)) {
          continue;
        }
        if (options.connectToAnyExistingPath && canConnectToExistingPath(nb, current.z, dir, options.isQueue)) {
          return reconstructPath(nodes, current);
        }
        // For queues, connecting onto a regular path at matching Z is also a valid goal!
        if (
          options.connectToAnyExistingPath &&
          options.isQueue &&
          !nb.pathIsQueue &&
          canConnectToExistingPath(nb, current.z, dir, false)
        ) {
          return reconstructPath(nodes, current);
        }
        continue;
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
            tr.slopeType,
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
          options.isQueue &&
          touchesNonParentAncestor(nodes, current, nx, ny, tr.baseZ, tr.exitZ)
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

export function pathToActionCalls(
  path: PlannedPathTile[],
  style: FootpathStyleConfig,
): EngineActionCall[] {
  return path.map((p) => pathTileToActionCall(p, style));
}
