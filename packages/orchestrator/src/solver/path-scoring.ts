import { DIR_DELTAS, LAND_STEP_Z, manhattan } from "@neuro-coaster/protocol";
import { pathEdgeZ, type TileGrid } from "../world/tile-grid.ts";
import type { PathEndpoint, PathPlanOptions } from "./pathfinder.ts";

/** How far above land or water paths are planned unless a job asks for more. */
export const DEFAULT_PATH_HEIGHT = 4 * LAND_STEP_Z;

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
      if (!next || (!next.owned && !next.hasRights) || next.hasPath || next.hasEntrance || next.hasScenery) continue;
      const index = next.y * grid.width + next.x;
      if (distances[index] !== -1 || grid.hasWallBetween(t.x, t.y, dir)) continue;
      if (t.hasPath) {
        if (t.pathSlopeDir !== null && (dir & 1) !== (t.pathSlopeDir & 1)) continue;
        const z = pathEdgeZ(t, dir);
        if (z < next.surfaceZ || z > Math.max(next.surfaceZ, next.waterHeight) + DEFAULT_PATH_HEIGHT) continue;
      }
      distances[index] = distances[t.y * grid.width + t.x]! + 1;
      queue.push(next);
    }
  }
  accessDistances.set(paths, distances);
  return distances;
}

export function pathHeuristic(grid: TileGrid, start: PathEndpoint, heuristicTargets: readonly PathEndpoint[],
  options: PathPlanOptions, useNetwork: boolean) {
  // A nearby path behind a wall can draw the entire search into a dead end.
  // Weight the walkable distance for long detours. The 3D search still checks
  // every tile, slope, turn and connection before accepting a route.
  const guidance = !options.isQueue && useNetwork &&
    (options.maxHeightAboveSurface ?? DEFAULT_PATH_HEIGHT) === DEFAULT_PATH_HEIGHT ? distancesToPaths(grid) : null;
  const distance = guidance?.[start.y * grid.width + start.x];
  // The surface distance field is guidance only. A buried route can pass
  // through a tile that looks completely blocked from above.
  const detour = guidance && distance !== undefined && (options.dockStart || distance > 16);
  return (x: number, y: number, z: number): number => {
    if (detour) {
      const steps = guidance[y * grid.width + x]!;
      if (steps >= 0) return 2.5 * steps;
    }
    let best = Infinity;
    for (const t of heuristicTargets) {
      const dist = manhattan(t, { x, y }) + Math.abs(t.z - z) / LAND_STEP_Z;
      if (dist < best) best = dist;
    }
    return best;
  };
}

/** Score only legal moves. Apply each surcharge in order to preserve A* ties. */
export function pathCost(previous: number, step: number, aboveTrack: boolean, buried: boolean) {
  return previous + step + (aboveTrack ? 0.8 : 0) + (buried ? 0.8 : 0);
}
