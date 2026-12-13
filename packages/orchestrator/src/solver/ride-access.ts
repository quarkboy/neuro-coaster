import { DIR_DELTAS, tileKey, type RideSummary } from "@neuro-coaster/protocol";
import { doorstep, rideAccess } from "./ride-operations.ts";
import { pathEdgesMeet, type TileGrid } from "../world/tile-grid.ts";
import { findPath, findQueue, type PlannedPathTile } from "./pathfinder.ts";
import { queueTarget } from "./queue-length.ts";

type Station = RideSummary["stations"][number];
type Access = ReturnType<ReturnType<typeof rideAccess>>;
export type AccessJob = "repair_entrance" | "repair_exit" | "extend_queue";

// Never replace existing paths or clear scenery to retrofit a working park.
function safe(grid: TileGrid, path: PlannedPathTile[] | null): path is PlannedPathTile[] {
  return (
    !!path?.length &&
    path.length <= 24 &&
    path.every((p) => {
      const t = grid.get(p.x, p.y);
      if (!t || t.hasPath || t.hasEntrance || t.hasScenery || t.isParkEntrance || t.features?.length) return false;
      if (!t.wallEdges) return true;
      if (p.isQueue) return false;
      return (
        !p.slopeType ||
        !t.walls?.some((w) => (w.direction & 1) === (p.slopeDirection & 1) && w.z >= p.baseZ && w.z < p.baseZ + 48)
      );
    })
  );
}

/** A broken midway can strand several complete rides. Bridge the nearest gap
 * on that component instead of laying a parallel path from every hut. */
function rejoin(grid: TileGrid, first: NonNullable<Access["exit"]>) {
  const network = grid.getReachablePathTiles().filter((p) => grid.permits(p, p.pathZ, p.pathZ + 32));
  if (!network.length) return null;
  const physical = new Set(grid.getReachablePathTiles(true).map((t) => [t.x, t.y, t.pathZ].join()));
  const component = [first];
  const seen = new Set([[first.x, first.y, first.pathZ].join()]);
  const starts = [];
  for (let i = 0; i < component.length; i++) {
    const p = component[i]!;
    if (physical.has([p.x, p.y, p.pathZ].join())) return null; // Check signs instead.
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const x = p.x + dx,
        y = p.y + dy;
      const n = grid.get(x, y);
      if (!n) continue;
      if (n.hasPath) {
        for (const deck of [n, ...(n.upperPaths ?? [])]) {
          const key = [x, y, deck.pathZ].join();
          if (deck.pathIsQueue || seen.has(key) || !pathEdgesMeet(p, deck, dir)) continue;
          seen.add(key);
          component.push({ ...deck, x, y });
        }
      } else if (
        p.pathSlopeDir === null &&
        (n.owned || n.hasRights) &&
        !n.hasScenery &&
        !n.hasEntrance &&
        !grid.hasWallBetween(p.x, p.y, dir, p.pathZ)
      ) {
        let distance = Infinity;
        for (const goal of network)
          distance = Math.min(
            distance,
            Math.abs(x - goal.x) + Math.abs(y - goal.y) + Math.abs(p.pathZ - goal.pathZ) / 16,
          );
        if (distance <= 24) starts.push({ x, y, z: p.pathZ, fromDir: dir, distance });
      }
    }
  }
  const blockedZIntervals = new Map<string, { lowZ: number; highZ: number }[]>();
  for (let y = 0; y < grid.height; y++)
    for (let x = 0; x < grid.width; x++) {
      const tile = grid.get(x, y);
      if (tile?.walls?.length)
        blockedZIntervals.set(
          tileKey(x, y),
          (tile.spans ?? []).filter((s) => s.kind === "wall").map((s) => ({ lowZ: s.baseZ, highZ: s.clearanceZ })),
        );
    }
  let best: PlannedPathTile[] | null = null;
  for (const start of starts.sort((a, b) => a.distance - b.distance).slice(0, 96)) {
    if (best && start.distance >= best.length) break;
    const path = findPath(grid, start, [], {
      isQueue: false,
      connectToAnyExistingPath: true,
      blockedZIntervals,
      forbidWidePaths: true,
      maxIterations: 900,
    });
    if (safe(grid, path) && (!best || path.length < best.length)) best = path;
  }
  return best;
}

export function planAccess(grid: TileGrid, ride: RideSummary, st: Station, job: AccessJob) {
  const a = rideAccess(grid)(ride.id, st);
  const exit = job === "repair_exit";
  const start = doorstep(exit ? st.exit : st.entrance);
  if (!start || (exit && a.exitOK) || (job === "repair_entrance" && a.entranceOK)) return null;
  const end = exit ? a.exit : a.approach;
  if (end && job !== "extend_queue") return end.pathIsQueue ? null : rejoin(grid, end);
  const target = queueTarget(ride.type, ride.operation?.numCarsPerTrain);
  const tail = a.queue.at(-1);
  if (job === "extend_queue" && (!a.entranceOK || !tail || tail.pathSlopeDir !== null)) return null;
  if (!exit && tail) {
    if (tail.pathSlopeDir !== null || grid.get(tail.x, tail.y)?.upperPaths?.length) return null;
    // Permit adjacency to exactly this terminal queue tile. Keep it blocked
    // for construction, and preserve every other queue's exclusion zone.
    const clone = grid.withSimulatedPaths([]);
    clone.get(tail.x, tail.y)!.hasPath = false;
    const blockedTiles = new Set([tileKey(tail.x, tail.y)]);
    let best: PlannedPathTile[] | null = null;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const x = tail.x + dx,
        y = tail.y + dy;
      if (grid.get(x, y)?.hasPath || grid.hasWallBetween(tail.x, tail.y, dir, tail.pathZ)) continue;
      const path = findQueue(clone, { x, y, z: tail.pathZ, fromDir: dir }, Math.max(3, target - a.queue.length), {
        blockedTiles,
        requireFlatStart: true,
        maxIterations: 800,
      });
      if (
        safe(grid, path) &&
        path.length > (best?.length ?? 0) &&
        !path.slice(1).some((p) => Math.abs(p.x - tail.x) + Math.abs(p.y - tail.y) === 1)
      )
        best = path;
    }
    return best;
  }
  const path = exit
    ? findPath(grid, start, [], { isQueue: false, connectToAnyExistingPath: true })
    : findQueue(grid, start, target, {});
  return safe(grid, path) ? path : null;
}
