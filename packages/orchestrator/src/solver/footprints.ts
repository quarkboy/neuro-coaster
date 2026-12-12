import {
  HEAT_CELL_TILES,
  worldToTile,
  type GuestHeatCell,
  type RideSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { groundTopZ, type TileGrid } from "../world/tile-grid.ts";

export interface RelativeTileOffset {
  dx: number;
  dy: number;
}

export interface FootprintSearchOptions {
  /** Rectangle size, used when `tileMask` is omitted (default 1x1). */
  width?: number;
  height?: number;
  /** Exact relative tiles (e.g. a flat ride mask or a TD6 footprint); overrides width/height. */
  tileMask?: RelativeTileOffset[];
  allowScenery?: boolean;
  /** Estimated walking distance from a proposed exit, allowing for detours. */
  accessDistance?: (origin: TileXY) => number;
  /** Specialized sites (e.g. docks) validate the entire mask at this origin. */
  acceptsFootprint?: (origin: TileXY) => boolean;
  /** Existing rides for duplicate-spacing penalties. */
  existingRides?: RideSummary[];
  /** Ride type ID to penalize nearby duplicates. */
  rideType?: number;
  /** Guest heat cells for traffic scoring. */
  heatCells?: GuestHeatCell[];
  /** Maximum Manhattan distance from nearest path tile (default 14). */
  maxPathDistance?: number;
  /** Maximum number of diverse candidate sites to return (default 15). */
  limit?: number;
  /** Minimum tile separation between returned sites (default 4). */
  minSpacing?: number;
  /** Require flat ground across all footprint tiles (default true). */
  requireFlat?: boolean;
  /** Optional maximum terrain relief (maxEffGroundZ - minGroundZ) when requireFlat is false. */
  maxRelief?: number;
}

export interface CandidateSite {
  /** Anchor tile. */
  x: number;
  y: number;
  baseZ: number;
  score: number;
  nearestPathDist: number;
  nearestPathZ: number;
  tiles: TileXY[];
}

function buildRectMask(width: number, height: number): RelativeTileOffset[] {
  const mask: RelativeTileOffset[] = [];
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      mask.push({ dx, dy });
    }
  }
  return mask;
}

export function findCandidateSites(
  grid: TileGrid,
  options: FootprintSearchOptions,
): CandidateSite[] {
  const mask = options.tileMask ?? buildRectMask(options.width ?? 1, options.height ?? 1);
  const maxPathDist = options.maxPathDistance ?? 14;
  const limit = options.limit ?? 15;
  const minSpacing = options.minSpacing ?? 4;
  const requireFlat = options.requireFlat ?? true;

  const pathTiles = grid.getReachablePathTiles();
  if (pathTiles.length === 0) {
    return [];
  }

  const heatLookup = new Map<string, number>();
  for (const hc of options.heatCells ?? []) {
    heatLookup.set(`${hc.cellX},${hc.cellY}`, hc.count);
  }

  const sameTypeCoords: Array<{ x: number; y: number }> = [];
  if (options.rideType !== undefined && options.existingRides) {
    for (const r of options.existingRides) {
      if (r.type === options.rideType && r.stations[0]) {
        sameTypeCoords.push({
          x: worldToTile(r.stations[0].x),
          y: worldToTile(r.stations[0].y),
        });
      }
    }
  }

  const rawCandidates: CandidateSite[] = [];

  for (let ty = 1; ty < grid.height - 1; ty++) {
    for (let tx = 1; tx < grid.width - 1; tx++) {
      if (options.acceptsFootprint && !options.acceptsFootprint({ x: tx, y: ty })) continue;
      let valid = true;
      let maxGroundZ = -Infinity;
      let maxEffGroundZ = -Infinity;
      let minGroundZ = Infinity;
      let sceneryCount = 0;
      const footprintTiles: Array<{ x: number; y: number }> = [];

      for (const off of mask) {
        const cx = tx + off.dx;
        const cy = ty + off.dy;
        const t = grid.get(cx, cy);
        if (!t || (!options.acceptsFootprint && !grid.isClearForBuilding(cx, cy, options.allowScenery ?? true))) {
          valid = false;
          break;
        }
        if (requireFlat && t.slope !== 0) {
          valid = false;
          break;
        }
        const effZ = groundTopZ(t);
        if (t.hasScenery) sceneryCount++;
        if (t.surfaceZ > maxGroundZ) maxGroundZ = t.surfaceZ;
        if (effZ > maxEffGroundZ) maxEffGroundZ = effZ;
        if (t.surfaceZ < minGroundZ) minGroundZ = t.surfaceZ;
        footprintTiles.push({ x: cx, y: cy });
      }

      if (!valid) continue;
      if (requireFlat && maxGroundZ !== minGroundZ) continue;
      if (!requireFlat && options.maxRelief !== undefined && maxEffGroundZ - minGroundZ > options.maxRelief) {
        continue;
      }

      const baseZ = requireFlat ? maxGroundZ : maxEffGroundZ;
      let nearestPathDist = Infinity;
      let nearestPathZ = baseZ;

      for (const pt of pathTiles) {
        const d = Math.abs(pt.x - tx) + Math.abs(pt.y - ty);
        if (d < nearestPathDist) {
          nearestPathDist = d;
          nearestPathZ = pt.pathZ;
        }
      }

      if (nearestPathDist > maxPathDist) continue;

      const cellX = Math.floor(tx / HEAT_CELL_TILES);
      const cellY = Math.floor(ty / HEAT_CELL_TILES);
      const localHeat = heatLookup.get(`${cellX},${cellY}`) ?? 0;

      let duplicatePenalty = 0;
      for (const dup of sameTypeCoords) {
        const d = Math.abs(dup.x - tx) + Math.abs(dup.y - ty);
        if (d < 20) duplicatePenalty += (20 - d) * 4;
      }

      const heightDiffPenalty = Math.abs(baseZ - nearestPathZ) / 8;
      const reliefPenalty = ((maxEffGroundZ - minGroundZ) / 8) * 3;
      const access = options.accessDistance?.({ x: tx, y: ty }) ?? nearestPathDist;
      if (access < 0) continue;
      const score =
        100 +
        localHeat * 3 -
        access * 4 -
        heightDiffPenalty * 3 -
        reliefPenalty -
        sceneryCount * 2 -
        duplicatePenalty;

      rawCandidates.push({
        x: tx,
        y: ty,
        baseZ,
        score,
        nearestPathDist,
        nearestPathZ,
        tiles: footprintTiles,
      });
    }
  }

  rawCandidates.sort((a, b) => b.score - a.score);

  const selected: CandidateSite[] = [];
  for (const cand of rawCandidates) {
    const tooClose = selected.some(
      (s) => Math.abs(s.x - cand.x) + Math.abs(s.y - cand.y) < minSpacing,
    );
    if (tooClose) continue;
    selected.push(cand);
    if (selected.length >= limit) break;
  }

  return selected;
}
