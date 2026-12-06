import { DIR_DELTAS, tileKey } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import type { BuildPlan } from "./build-plan.ts";
import { pathTileToActionCall, type FootpathStyleConfig, type PlannedPathTile } from "./pathfinder.ts";

const MAX_EXTENSION_TILES = 3;

export interface PathExpansionPlan {
  plan: BuildPlan;
  /** Existing path tile the extension grows from. */
  from: { x: number; y: number };
  /** Tile just past the end of the extension, for describing its direction. */
  toward: { x: number; y: number };
}

/**
 * Lazily yields short straight extensions off the reachable path network
 * (up to three flat tiles each) that keep paths single-wide.
 */
export function* planPathExpansions(
  grid: TileGrid,
  pathStyle: FootpathStyleConfig,
): Generator<PathExpansionPlan> {
  const seen = new Set<string>();

  for (const pt of grid.getReachablePathTiles()) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if (grid.hasWallBetween(pt.x, pt.y, dir)) continue;
      const startKey = tileKey(pt.x + dx, pt.y + dy);
      if (seen.has(startKey)) continue;

      const tiles: PlannedPathTile[] = [];
      let prevX = pt.x;
      let prevY = pt.y;
      let cx = pt.x + dx;
      let cy = pt.y + dy;
      while (tiles.length < MAX_EXTENSION_TILES) {
        if (grid.hasWallBetween(prevX, prevY, dir)) break;
        const tile = grid.get(cx, cy);
        if (!tile || !grid.isClearForBuilding(cx, cy, true) || tile.surfaceZ > pt.pathZ) break;
        if (grid.wouldCreateWidePath(cx, cy, pt.pathZ)) break;
        tiles.push({
          x: cx,
          y: cy,
          baseZ: pt.pathZ,
          exitZ: pt.pathZ,
          slopeType: 0,
          slopeDirection: 0,
          isQueue: false,
        });
        prevX = cx;
        prevY = cy;
        cx += dx;
        cy += dy;
      }
      if (tiles.length === 0) continue;
      seen.add(startKey);

      yield {
        from: { x: pt.x, y: pt.y },
        toward: { x: cx, y: cy },
        plan: {
          kind: "path",
          label: "Path Expansion",
          site: { x: tiles[0].x, y: tiles[0].y },
          rotation: 0,
          baseZ: pt.pathZ,
          footprint: tiles.map((t) => ({ x: t.x, y: t.y })),
          steps: tiles.map((t) => ({
            kind: "path",
            tile: { x: t.x, y: t.y },
            z: t.baseZ,
            call: pathTileToActionCall(t, pathStyle),
            usesRide: false,
          })),
          queueTiles: 0,
          exitTiles: tiles.length,
        },
      };
    }
  }
}
