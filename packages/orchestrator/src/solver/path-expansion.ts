import { CLEARANCE_Z, DIR_DELTAS, LAND_STEP_Z, tileKey } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import type { BuildPlan } from "./build-plan.ts";
import { findPath, canSupportPathAt, pathTileToActionCall, type FootpathStyleConfig, type PlannedPathTile } from "./pathfinder.ts";
import { DEFAULT_PATH_HEIGHT } from "./path-scoring.ts";

const MAX_EXTENSION_TILES = 3;

interface PathExpansionPlan {
  plan: BuildPlan;
  /** Existing path tile the extension grows from. */
  from: { x: number; y: number };
  /** The destination or tile beyond it, for describing the extension. */
  toward: { x: number; y: number };
}

/**
 * Suggests a crossing where useful, then short, single-wide extensions.
 */
export function* planPathExpansions(
  grid: TileGrid,
  pathStyle: FootpathStyleConfig,
): Generator<PathExpansionPlan> {
  const reachable = grid.getReachablePathTiles();
  // A ramp can be the only way into the park. Leave it along its axis at
  // the open edge height and look for a level landing on nearby terrain.
  for (const ramp of reachable) {
    const up = ramp.pathSlopeDir;
    if (up === null || ramp.pathIsQueue ||
        !grid.permits(ramp, ramp.pathZ, ramp.pathZ + LAND_STEP_Z + CLEARANCE_Z)) continue;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if ((dir !== up && dir !== (up ^ 2)) || (ramp.pathEdges & (1 << dir))) continue;
      const z = ramp.pathZ + (dir === up ? LAND_STEP_Z : 0);
      const start = { x: ramp.x + dx, y: ramp.y + dy, z, fromDir: dir };
      if (grid.get(start.x, start.y)?.hasPath) continue;
      const targets = [];
      for (let ahead = 1; ahead <= 12; ahead++) {
        for (let side = -6; side <= 6; side++) {
          const x = ramp.x + ahead * dx + side * dy;
          const y = ramp.y + ahead * dy - side * dx;
          if (!grid.isFlatSurface(x, y) || !grid.isClearForBuilding(x, y, false)) continue;
          const surface = grid.get(x, y)!.surfaceZ;
          // Reserve one flat tile and avoid detours purely to gain height.
          if (Math.abs(z - surface) <= (ahead + Math.abs(side) - 1) * LAND_STEP_Z) {
            targets.push({ x, y, z: surface });
          }
        }
      }
      const route = findPath(grid, start, targets, { isQueue: false, requireFlatTarget: true, maxIterations: 600 });
      const end = route?.at(-1);
      if (route && end && route.length <= 14) {
        yield extension({ x: ramp.x, y: ramp.y, pathZ: z }, route, { x: end.x, y: end.y }, pathStyle);
      }
    }
  }
  const paths = reachable.filter(p =>
    p.pathSlopeDir === null && grid.permits(p, p.pathZ, p.pathZ + CLEARANCE_Z));
  // Reserve one menu slot for a complete crossing to usable land. Keep the
  // ordinary, inexpensive extensions available even in water-heavy parks.
  let attempts = 0;
  outer: for (const pt of paths) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      let gap = false;
      for (let i = 1; i <= 12; i++) {
        const x = pt.x + dx * i, y = pt.y + dy * i;
        const t = grid.get(x, y);
        if (!t || !(t.owned || t.hasRights) || t.isParkEntrance || t.hasEntrance || (t.owned && t.hasPath)) break;
        if (!t.owned || t.waterHeight || t.surfaceZ >= pt.pathZ + CLEARANCE_Z) {
          gap = true;
          continue;
        }
        if (!gap || i < 4 || !grid.isClearForBuilding(x, y, false) || t.slope) continue;
        if (++attempts > 36) break outer;
        const route = findPath(grid, { x: pt.x, y: pt.y, z: pt.pathZ, direction: dir },
          [{ x, y, z: t.surfaceZ }], { isQueue: false, maxIterations: 160 });
        if (!route?.length || route.length > 14 || route.at(-1)?.slopeType ||
            !route.some(p => {
              const cell = grid.get(p.x, p.y)!;
              return !cell.owned || cell.waterHeight || p.baseZ < cell.surfaceZ;
            })) continue;
        yield extension(pt, route, { x, y }, pathStyle);
        break outer;
      }
    }
  }

  // Without an interior path, extend straight through the central gate.
  const starts = paths.length
    ? paths.map(p => ({ x: p.x, y: p.y, pathZ: p.pathZ, directions: DIR_DELTAS }))
    : [...grid.gateStarts()].map(g => ({ x: g.x, y: g.y, pathZ: g.z, directions: [g] }));
  const seen = new Set<string>();
  for (const pt of starts) {
    for (const { dx, dy, dir } of pt.directions) {
      if (grid.hasWallBetween(pt.x, pt.y, dir)) continue;
      const startKey = tileKey(pt.x + dx, pt.y + dy);
      if (seen.has(startKey)) continue;

      const tiles: PlannedPathTile[] = [];
      let prevX = pt.x;
      let prevY = pt.y;
      let cx = pt.x + dx;
      let cy = pt.y + dy;
      while (tiles.length < MAX_EXTENSION_TILES) {
        if (grid.hasWallBetween(prevX, prevY, dir, pt.pathZ)) break;
        const tile = grid.get(cx, cy);
        if (!tile || !canSupportPathAt(grid, cx, cy, pt.pathZ, pt.pathZ, null,
            false, DEFAULT_PATH_HEIGHT, true)) break;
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

      yield extension(pt, tiles, { x: cx, y: cy }, pathStyle);
    }
  }
}

function extension(pt: { x: number; y: number; pathZ: number }, tiles: PlannedPathTile[],
  toward: { x: number; y: number }, pathStyle: FootpathStyleConfig): PathExpansionPlan {
  return {
    from: { x: pt.x, y: pt.y },
    toward,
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
