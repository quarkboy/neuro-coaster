import { pointKey, DIR_DELTAS, type RideSummary, type SceneryFeature } from "@neuro-coaster/protocol";
import { pathAccess } from "../world/path-access.ts";
import { pathEdgesMeet, type TileGrid } from "../world/tile-grid.ts";

/** Reconstruct just this closure without changing the live map. This repeats
 * the escape and destination checks even if the park has since been edited. */
export function planRemoval(grid: TileGrid, rides: RideSummary[], id: string, signs: SceneryFeature[]) {
  const trial = grid.withSimulatedPaths([]);
  for (const f of signs) {
    const t = trial.get(f.x, f.y);
    if (
      !t?.features?.some(
        (b) =>
          b.type === "banner" &&
          b.owned &&
          b.noEntry &&
          b.direction === f.direction &&
          b.z === f.z &&
          b.bannerId === f.bannerId,
      )
    )
      return;
    t.features = t.features.filter((b) => b.type !== "banner" || b.bannerId !== f.bannerId);
  }
  const route = pathAccess(trial, rides).detours.find((d) => d.id === id);
  if (!route || route.gates.length !== signs.length) return;
  const area = new Map(route.tiles.map((t) => [pointKey(t), t]));
  const active = new Set(grid.getReachablePathTiles().map(pointKey));
  const order: typeof route.tiles = [];
  const seen = new Set<string>();
  for (const point of area.values()) {
    const t = grid.get(point.x, point.y);
    if (
      !t?.owned ||
      !t.hasPath ||
      t.pathIsQueue ||
      t.pathZ !== point.z ||
      t.upperPaths?.length ||
      t.hasTrack ||
      t.hasEntrance ||
      t.isParkEntrance ||
      t.pathHasAddition ||
      t.features?.length ||
      active.has(pointKey(point))
    )
      return;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const n = grid.get(t.x + dx, t.y + dy);
      if (!n?.hasPath || !pathEdgesMeet(t, n, dir) || area.has(pointKey(n))) continue;
      // Do not sever the return path of an older closure or disturb a queue.
      if (n.pathIsQueue || !active.has(pointKey(n))) return;
      if (!seen.has(pointKey(t))) order.push(point);
      seen.add(pointKey(t));
    }
  }
  // Remove from the far ends first. On interruption every remaining tile
  // still has a physical way back to a boundary for staff.
  for (const point of order) {
    const t = grid.get(point.x, point.y)!;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const n = grid.get(t.x + dx, t.y + dy);
      if (!n || seen.has(pointKey(n)) || !pathEdgesMeet(t, n, dir)) continue;
      const next = area.get(pointKey(n));
      if (!next) continue;
      seen.add(pointKey(n));
      order.push(next);
    }
  }
  return order.length === area.size ? order.reverse() : undefined;
}
