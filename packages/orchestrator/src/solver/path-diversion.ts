import { DIR_DELTAS, tileKey, type TileSummary, type TileXY } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import { findPath, pathToSimulatedSteps, type PlannedPathTile, type ZInterval } from "./pathfinder.ts";

export interface Diversion {
  remove: TileSummary[];
  bypass: PlannedPathTile[];
}

export const deckKey = (p: TileSummary) => [p.x, p.y, p.pathZ].join(",");

export function removable(grid: TileGrid, t: TileSummary): boolean {
  return !!(
    t.owned &&
    t.hasPath &&
    !t.pathIsQueue &&
    !t.upperPaths?.length &&
    !t.pathHasAddition &&
    !t.pathHasBin &&
    !t.features?.length &&
    !t.hasEntrance &&
    !t.isParkEntrance &&
    !t.hasTrack &&
    !t.hasScenery &&
    !t.walls?.length &&
    DIR_DELTAS.every(({ dx, dy }) => {
      const n = grid.get(t.x + dx, t.y + dy);
      return (
        n &&
        !n.hasEntrance &&
        !n.isParkEntrance &&
        !n.pathIsQueue &&
        !n.upperPaths?.some((p) => p.pathIsQueue) &&
        !n.features?.some((f) => f.type === "banner")
      );
    })
  );
}

export function missingPaths(grid: TileGrid, expected: TileSummary[]): TileSummary[] {
  const reachable = new Set(grid.getReachablePathTiles().map(deckKey));
  return expected.filter((t) => !reachable.has(deckKey(t)));
}

// Search outwards from the stranded side. Connecting to a nearby path is
// insufficient on its own (one-way signs, separate decks and multiple cuts).
export function findBypass(
  cut: TileGrid,
  expected: TileSummary[],
  remove: TileXY[],
  blockedTiles: Set<string>,
  blockedZIntervals: Map<string, ZInterval[]>,
): PlannedPathTile[] | null {
  const lost = missingPaths(cut, expected);
  if (!lost.length) return [];
  let best: PlannedPathTile[] | null = null;
  const starts = lost.filter(
    (a) => a.pathSlopeDir === null && remove.some((t) => Math.abs(t.x - a.x) + Math.abs(t.y - a.y) <= 4),
  );
  for (const a of starts.slice(0, 16)) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const start = { x: a.x + dx, y: a.y + dy, z: a.pathZ, fromDir: dir };
      if (cut.get(start.x, start.y)?.hasPath) continue;
      const path = findPath(cut, start, [], {
        isQueue: false,
        blockedTiles,
        blockedZIntervals,
        connectToAnyExistingPath: true,
        maxIterations: 400,
      });
      if (!path?.length || path.length > 12 || (best && path.length >= best.length)) continue;
      if (
        path.some((p) => {
          const t = cut.get(p.x, p.y);
          return (
            !t?.owned ||
            t.hasPath ||
            t.hasScenery ||
            t.hasEntrance ||
            t.isParkEntrance ||
            blockedTiles.has(tileKey(p.x, p.y)) ||
            DIR_DELTAS.some((d) => {
              const n = cut.get(p.x + d.dx, p.y + d.dy);
              return n?.pathIsQueue || n?.features?.some((f) => f.type === "banner");
            })
          );
        })
      )
        continue;
      const after = cut.withSimulatedPaths(pathToSimulatedSteps(path));
      if (!missingPaths(after, expected).length) best = path;
    }
  }
  return best;
}

export function planDiversion(grid: TileGrid, remove: TileSummary[], huts: TileXY[], track: Map<string, ZInterval[]>) {
  if (!remove.length || remove.length > 4 || !remove.every((t) => removable(grid, t))) return null;
  const before = grid.getReachablePathTiles();
  if (remove.some((t) => !before.includes(t))) return null;
  const expected = before.filter((t) => !remove.includes(t));
  const cut = grid.withoutPaths(remove);
  const blocked = new Set([...remove, ...huts].map((t) => tileKey(t.x, t.y)));
  const bypass = findBypass(cut, expected, remove, blocked, track);
  if (!bypass) return null;
  return { grid: cut.withSimulatedPaths(pathToSimulatedSteps(bypass)), diversion: { remove, bypass } };
}
