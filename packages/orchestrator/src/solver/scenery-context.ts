import { pointKey, DIR_DELTAS, HEAT_CELL_TILES, tileKey, type TileSummary } from "@neuro-coaster/protocol";
import { cleaningGraph } from "../world/handyman.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { TileGrid } from "../world/tile-grid.ts";

/** Shared by retries of one job. Only use entrance-connected paths for sight lines and watering. */
export function sceneryContext(grid: TileGrid, world: DirectorWorldView, reserved: ReadonlySet<string> = new Set()) {
  const paths = cleaningGraph(grid, world.rides);
  const heat = new Map(world.guests.heatCells.map(c => [tileKey(c.cellX, c.cellY), c.count]));
  const gardeners = world.staff.filter(s => s.staffType === "handyman" && (s.orders & 2));
  const roam = gardeners.some(s => !s.patrol?.length);
  const watering = new Set(gardeners.flatMap(s => s.patrol?.map(pointKey) ?? []));
  const keepClear = new Set(reserved);
  // Preserve a straight two-tile extension from unfinished paths.
  for (const p of paths.values()) {
    if (p.queue || p.adjacent.length !== 1) continue;
    const back = p.adjacent[0]!;
    const dx = p.x - back.x, dy = p.y - back.y;
    for (let n = 1; n <= 2; n++) {
      const x = p.x + dx * n, y = p.y + dy * n;
      if (!grid.isClearForBuilding(x, y, false)) break;
      keepClear.add(tileKey(x, y));
    }
  }
  function inspect(t: TileSummary) {
    let visible = 0;
    let waterable = false;
    let pathDir: number | undefined;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      // Short, unobstructed lines of sight. Stop at walls, terrain steps and opaque structures.
      for (let n = 1; n <= 3; n++) {
        const x = t.x + dx * n, y = t.y + dy * n;
        const other = grid.get(x, y);
        if (!other || grid.hasWallBetween(x - dx, y - dy, dir) || other.surfaceZ > t.surfaceZ + 24) break;
        const id = tileKey(x, y);
        const p = paths.get(id);
        if (p && Math.abs(p.z - t.surfaceZ) < 32) {
          const crowd = heat.get(tileKey(Math.floor(x / HEAT_CELL_TILES), Math.floor(y / HEAT_CELL_TILES))) ?? 0;
          const value = (4 - n) * (2 + Math.min(8, crowd) + (p.queue ? 2 : 0));
          if (value > visible) { visible = value; pathDir = dir; }
          // Diagonals only get watered once severely wilted. Plan for regular care.
          if (n === 1 && (roam || watering.has(id))) waterable = true;
        }
        if (other.hasTrack || other.hasEntrance || other.hasScenery) break;
      }
    }
    return { visible, waterable, pathDir };
  }
  return { keepClear, inspect };
}

/** Leave one path-facing, level 4x4 site in a zone for a future flat ride or shop complex. */
export function spareBuildSite(grid: TileGrid, land: TileSummary[], reserved: ReadonlySet<string>): ReadonlySet<string> {
  const clear = new Set(land.filter(t => !t.slope && !reserved.has(pointKey(t))).map(pointKey));
  if (clear.size < 32) return reserved;
  for (const t of land) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if (!grid.get(t.x + dx, t.y + dy)?.hasPath || grid.hasWallBetween(t.x, t.y, dir)) continue;
      const patch: string[] = [];
      for (let depth = 0; depth < 4; depth++) {
        for (let offset = -1; offset <= 2; offset++) {
          const x = t.x - depth * dx + offset * dy, y = t.y - depth * dy - offset * dx;
          if (clear.has(tileKey(x, y)) && grid.get(x, y)?.surfaceZ === t.surfaceZ) patch.push(tileKey(x, y));
        }
      }
      if (patch.length === 16) return new Set([...reserved, ...patch]);
    }
  }
  return reserved;
}
