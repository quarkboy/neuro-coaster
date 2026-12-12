import {
  DIR_DELTAS, HEAT_CELL_TILES, LAND_STEP_Z, RideType, tileKey, worldToTile,
  type PathLayer, type TileXY,
} from "@neuro-coaster/protocol";
import { guestEdgeOpen, pathEdgesMeet, type TileGrid } from "../world/tile-grid.ts";
import type { DirectorWorldView } from "../world/world-view.ts";

export interface PathSite extends TileXY {
  layer: PathLayer;
}

/** Share one definition of walking distance for demand and existing coverage. */
export function walkPaths(
  grid: TileGrid, starts: PathSite[], radius: number,
  visit: (layer: PathLayer, distance: number) => void,
): void {
  const seen = new Set(starts.map(s => s.layer));
  const queue = starts.map(s => ({ ...s, distance: 0 }));
  for (let i = 0; i < queue.length; i++) {
    const { x, y, layer, distance } = queue[i];
    visit(layer, distance);
    if (distance >= radius) continue;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if (!(layer.pathEdges & (1 << dir)) || !guestEdgeOpen(grid.get(x,y)!,layer,dir)) continue;
      const tile = grid.get(x + dx, y + dy);
      if (!tile?.hasPath) continue;
      for (const next of [tile, ...(tile.upperPaths ?? [])]) {
        if (seen.has(next) || next.pathIsQueue !== layer.pathIsQueue || !pathEdgesMeet(layer, next, dir)) continue;
        if (layer.pathIsQueue && layer.queueRideId !== next.queueRideId) continue;
        seen.add(next);
        queue.push({ x: tile.x, y: tile.y, layer: next, distance: distance + 1 });
      }
    }
  }
}

export function queueKey(layer: PathLayer): string | undefined {
  return layer.queueRideId === undefined ? undefined : tileKey(layer.queueRideId, layer.queueStation ?? 0);
}

export function furnishingDemand(grid: TileGrid, world: DirectorWorldView, lengths: Map<string, number>) {
  const heat = new Map(world.guests.heatCells.map(c => [tileKey(c.cellX, c.cellY), c]));
  const waits = new Map<string, number>();
  const seating = new Map<PathLayer, number>();
  const waste = new Map<PathLayer, number>();

  // Seed at the path outside a stall or exit. Litter is already on the path.
  function source(point: TileXY, z: number | undefined, adjacent: boolean, scores: Map<PathLayer, number>, weight: number) {
    const starts: PathSite[] = [];
    function add(x: number, y: number) {
      const tile = grid.get(x, y);
      if (!tile?.hasPath) return;
      for (const layer of [tile, ...(tile.upperPaths ?? [])]) {
        if (layer.pathIsQueue || (z === undefined && layer !== tile)) continue;
        if (z !== undefined && Math.abs(layer.pathZ - z) > LAND_STEP_Z) continue;
        starts.push({ x, y, layer });
      }
    }
    add(point.x, point.y);
    if (adjacent) for (const { dx, dy } of DIR_DELTAS) add(point.x + dx, point.y + dy);
    walkPaths(grid, starts, 5, (layer, distance) => {
      scores.set(layer, (scores.get(layer) ?? 0) + weight * (6 - distance) / 6);
    });
  }

  for (const ride of world.rides) {
    const stall = ride.type === RideType.FOOD_STALL || ride.type === RideType.DRINK_STALL;
    ride.stations.forEach((st, i) => {
      waits.set(tileKey(ride.id, st.stationIndex ?? i), st.queueMinutes ?? 0);
      const p = st.exit ?? st;
      const point = { x: worldToTile(p.x), y: worldToTile(p.y) };
      if (stall) source(point, st.z, true, waste, 14);
      else if (st.hasExit) source(point, st.z, true, seating, 3 + Math.min(18, Math.max(0, ride.nausea) / 35));
    });
  }
  for (const litter of world.guests.litter ?? []) {
    source(litter, litter.z, false, litter.vomit ? seating : waste, 18);
  }

  return ({ x, y, layer }: PathSite) => {
    const cell = heat.get(tileKey(Math.floor(x / HEAT_CELL_TILES), Math.floor(y / HEAT_CELL_TILES)));
    // Saturate crowds so a busy cell can't drown out direct evidence of need.
    const traffic = Math.min(10, Math.sqrt(cell?.count ?? 0) * 2);
    const key = queueKey(layer);
    const minutes = key ? waits.get(key) ?? 0 : 0;
    const length = key ? lengths.get(key) ?? 0 : 0;
    return {
      bench: traffic + (seating.get(layer) ?? 0) + Math.min(15, (cell?.needRest ?? 0) * 3),
      bin: traffic + (waste.get(layer) ?? 0),
      lamp: traffic,
      fountain: traffic,
      queueTv: minutes * 4 + Math.min(12, length / 2) + traffic / 4,
    };
  };
}
