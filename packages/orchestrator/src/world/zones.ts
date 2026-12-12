import { cleaningGraph, key as pathKey, patrolBoxes, planHandymen } from "./handyman.ts";
import {
  DIR_DELTAS,
  type PathLayer,
  HEAT_CELL_TILES,
  tileToWorld,
  worldToTile,
  type GuestHeatCell,
  type RideSummary,
  type StaffSummary,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import { pathEdgesMeet, type TileGrid } from "./tile-grid.ts";

const SECTOR_SIZE = 16;

function labelSector(
  cx: number,
  cy: number,
  mapWidth: number,
  mapHeight: number,
): string {
  const dx = cx - mapWidth / 2;
  const dy = cy - mapHeight / 2;
  if (Math.hypot(dx, dy) < Math.min(mapWidth, mapHeight) * 0.16) {
    return "Central Park";
  }
  const ns = dy < -mapHeight * 0.12 ? "North" : dy > mapHeight * 0.12 ? "South" : "";
  const ew = dx < -mapWidth * 0.12 ? "West" : dx > mapWidth * 0.12 ? "East" : "";
  const dir = [ns, ew].filter(Boolean).join("-");
  return dir ? `${dir} Sector` : "Midway Sector";
}

export function clusterZones(
  grid: TileGrid,
  rides: RideSummary[],
  heatCells: GuestHeatCell[],
): ZoneSummary[] {
  const cols = Math.ceil(grid.width / SECTOR_SIZE);
  const rows = Math.ceil(grid.height / SECTOR_SIZE);

  const heatBySector = new Map<string, number>();
  for (const hc of heatCells) {
    const sx = Math.floor((hc.cellX * HEAT_CELL_TILES) / SECTOR_SIZE);
    const sy = Math.floor((hc.cellY * HEAT_CELL_TILES) / SECTOR_SIZE);
    const key = `${sx},${sy}`;
    heatBySector.set(key, (heatBySector.get(key) ?? 0) + hc.count);
  }

  const ridesBySector = new Map<string, number[]>();
  for (const r of rides) {
    const st = r.stations[0];
    if (!st) continue;
    const tx = worldToTile(st.x);
    const ty = worldToTile(st.y);
    const sx = Math.floor(tx / SECTOR_SIZE);
    const sy = Math.floor(ty / SECTOR_SIZE);
    const key = `${sx},${sy}`;
    const list = ridesBySector.get(key) ?? [];
    list.push(r.id);
    ridesBySector.set(key, list);
  }

  const active = cleaningGraph(grid, []);
  const zones: ZoneSummary[] = [];
  const nameCounts = new Map<string, number>();
  let nextId = 1;

  for (let sy = 0; sy < rows; sy++) {
    for (let sx = 0; sx < cols; sx++) {
      let ownedTiles = 0;
      let buildableTiles = 0;
      let pathTiles = 0, activePaths = 0;
      const x0 = sx * SECTOR_SIZE;
      const y0 = sy * SECTOR_SIZE;
      const x1 = Math.min(grid.width, x0 + SECTOR_SIZE);
      const y1 = Math.min(grid.height, y0 + SECTOR_SIZE);

      for (let ty = y0; ty < y1; ty++) {
        for (let tx = x0; tx < x1; tx++) {
          const t = grid.get(tx, ty);
          if (!t || !t.owned) continue;
          ownedTiles++;
          if (t.hasPath) pathTiles++;
          if (t.hasPath && active.has(pathKey(t))) activePaths++;
          if (grid.isClearForBuilding(tx, ty)) buildableTiles++;
        }
      }

      const key = `${sx},${sy}`;
      const rideIds = ridesBySector.get(key) ?? [];
      if (ownedTiles === 0 || (buildableTiles < 6 && pathTiles === 0 && rideIds.length === 0)) {
        continue;
      }

      const centerX = Math.floor((x0 + x1) / 2);
      const centerY = Math.floor((y0 + y1) / 2);
      const baseName = labelSector(centerX, centerY, grid.width, grid.height);
      const count = (nameCounts.get(baseName) ?? 0) + 1;
      nameCounts.set(baseName, count);
      const name = count === 1 ? baseName : `${baseName} ${count}`;

      zones.push({
        id: nextId++,
        name,
        centerX,
        centerY,
        rideIds,
        buildableTiles,
        trafficScore: (heatBySector.get(key) ?? 0) * 10 + activePaths,
      });
    }
  }

  return zones.sort((a, b) => b.trafficScore - a.trafficScore || b.buildableTiles - a.buildableTiles);
}

export interface StaffPatrolBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface StaffPatrolAssignment {
  staffId: number;
  staffType: "handyman" | "mechanic";
  boxes: StaffPatrolBox[];
}

function clampTileCoord(v: number, maxExclusive: number): number {
  return Math.max(1, Math.min(Math.max(1, maxExclusive - 2), v));
}

function boundingBoxForTiles(
  tiles: Array<{ x: number; y: number }>,
  pad: number,
  gridWidth: number,
  gridHeight: number,
): StaffPatrolBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of tiles) {
    if (t.x < minX) minX = t.x;
    if (t.y < minY) minY = t.y;
    if (t.x > maxX) maxX = t.x;
    if (t.y > maxY) maxY = t.y;
  }
  const tx1 = clampTileCoord(minX - pad, gridWidth);
  const ty1 = clampTileCoord(minY - pad, gridHeight);
  const tx2 = Math.max(tx1, clampTileCoord(maxX + pad, gridWidth));
  const ty2 = Math.max(ty1, clampTileCoord(maxY + pad, gridHeight));
  return { x1: tileToWorld(tx1), y1: tileToWorld(ty1), x2: tileToWorld(tx2), y2: tileToWorld(ty2) };
}

function partitionPoints<T extends { x: number; y: number }>(points: T[], k: number): T[][] {
  if (k <= 0 || points.length === 0) return [];
  if (k === 1 || points.length <= 1) return [points];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const axis = maxX - minX >= maxY - minY ? "x" : "y";
  const sorted = [...points].sort((a, b) => a[axis] - b[axis]);
  const leftCount = Math.floor(k / 2);
  const rightCount = k - leftCount;
  const splitIdx = Math.max(1, Math.min(sorted.length - 1, Math.round((sorted.length * leftCount) / k)));

  return [
    ...partitionPoints(sorted.slice(0, splitIdx), leftCount),
    ...partitionPoints(sorted.slice(splitIdx), rightCount),
  ];
}

/** Patrol box covering a zone's walkable path tiles (or owned tiles if none are paved yet). */
export function computeZonePatrolBox(grid: TileGrid, zone: ZoneSummary): StaffPatrolBox {
  const half = Math.floor(SECTOR_SIZE / 2);
  const x0 = Math.max(0, zone.centerX - half);
  const y0 = Math.max(0, zone.centerY - half);
  const x1 = Math.min(grid.width - 1, x0 + SECTOR_SIZE - 1);
  const y1 = Math.min(grid.height - 1, y0 + SECTOR_SIZE - 1);

  const pathTiles: Array<{ x: number; y: number }> = [];
  const ownedTiles: Array<{ x: number; y: number }> = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const t = grid.get(tx, ty);
      if (!t || !t.owned) continue;
      ownedTiles.push({ x: tx, y: ty });
      if (t.hasPath) pathTiles.push({ x: tx, y: ty });
    }
  }
  const basis =
    pathTiles.length > 0
      ? pathTiles
      : ownedTiles.length > 0
        ? ownedTiles
        : [{ x: zone.centerX, y: zone.centerY }];
  return boundingBoxForTiles(basis, 1, grid.width, grid.height);
}

// Dispatch checks the exit tile, but pathfinding cannot leave a patrol once inside.
// Leave the mechanic unrestricted if the box cuts a path network into separate parts.
// Compare actual path layers so an overpass cannot create a phantom junction.
export function connectedMechanicBox(grid: TileGrid, box: StaffPatrolBox): boolean {
  const paths = new Map<string, PathLayer[]>();
  const firstX = worldToTile(box.x1), firstY = worldToTile(box.y1);
  const lastX = worldToTile(box.x2), lastY = worldToTile(box.y2);
  const todo: { x: number; y: number; layer: PathLayer }[] = [];
  let total = 0;
  for (let y = firstY; y <= lastY; y++) {
    for (let x = firstX; x <= lastX; x++) {
      const tile = grid.get(x, y);
      if (!tile?.hasPath) continue;
      const layers = [tile, ...(tile.upperPaths ?? [])];
      paths.set(pathKey({ x, y }), layers);
      total += layers.length;
      if (!todo.length) todo.push({ x, y, layer: tile });
    }
  }
  const seen = new Set<PathLayer>();
  for (const { x, y, layer } of todo) {
    if (seen.has(layer)) continue;
    seen.add(layer);
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const next = { x: x + dx, y: y + dy };
      for (const other of paths.get(pathKey(next)) ?? []) {
        if (!seen.has(other) && pathEdgesMeet(layer, other, dir)) todo.push({ ...next, layer: other });
      }
    }
  }
  return seen.size === total;
}

/**
 * Computes balanced, bounded OpenRCT2 patrol boxes for handymen (covering active
 * park paths without empty lawn sprawl) and mechanics (covering open/built rides).
 */
export function computeStaffPatrolAssignments(
  grid: TileGrid,
  rides: RideSummary[],
  staff: StaffSummary[],
): StaffPatrolAssignment[] {
  const assignments: StaffPatrolAssignment[] = [];
  const reachablePaths = grid.getReachablePathTiles();
  if (staff.some(s => s.staffType === "handyman")) {
    for (const [staffId, paths] of planHandymen(cleaningGraph(grid, rides), staff)) {
      if (paths.length) assignments.push({staffId, staffType: "handyman", boxes: patrolBoxes(paths)});
    }
  }

  const mechanics = staff
    .filter((s) => s.staffType === "mechanic" && (!s.patrolMode || s.patrolMode === "auto"))
    .sort((a, b) => a.id - b.id);
  const rideStations = rides
    .filter((r) => r.classification === "ride" && r.stations[0])
    .flatMap((r) => r.stations.map((station) => {
      const target = station.exit ?? station;
      return { x: worldToTile(target.x), y: worldToTile(target.y) };
    }));

  if (mechanics.length > 0) {
    if (rideStations.length > 0) {
      const groups = partitionPoints(
        rideStations,
        Math.min(mechanics.length, rideStations.length),
      );
      for (let i = 0; i < mechanics.length; i++) {
        const grp = groups[i % groups.length];
        const box = boundingBoxForTiles(grp, 5, grid.width, grid.height);
        assignments.push({
          staffId: mechanics[i].id,
          staffType: "mechanic",
          boxes: connectedMechanicBox(grid, box) ? [box] : [],
        });
      }
    } else if (reachablePaths.length > 0) {
      const fallbackBox = boundingBoxForTiles(reachablePaths, 3, grid.width, grid.height);
      for (const m of mechanics) {
        assignments.push({
          staffId: m.id,
          staffType: "mechanic",
          boxes: [fallbackBox],
        });
      }
    }
  }

  return assignments;
}
