import {
  HEAT_CELL_TILES,
  HEIGHT_UNIT_Z,
  manhattan,
  tileKey,
  worldToTile,
  type GuestHeatCell,
  type RideSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { effectiveGroundZ, groundTopZ, type TileGrid } from "../world/tile-grid.ts";

export interface RelativeTileOffset {
  dx: number;
  dy: number;
}

interface FootprintSearchOptions {
  /** Tiles the ride covers, relative to the site (e.g. a flat ride mask or a TD6 footprint). */
  tileMask: RelativeTileOffset[];
  allowScenery?: boolean;
  /** Score supported platforms at deck level, not on the lake bed. */
  allowDeck?: boolean;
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
  /** Optional maximum terrain relief (maxEffGroundZ - minGroundZ) including any water depth for supported platforms. */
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

export function findCandidateSites(
  grid: TileGrid,
  options: FootprintSearchOptions,
): CandidateSite[] {
  const mask = options.tileMask;
  const maxPathDist = options.maxPathDistance ?? 14;
  const limit = options.limit ?? 15;
  const minSpacing = options.minSpacing ?? 4;
  const requireFlat = options.requireFlat ?? true;
  const clear = options.allowDeck ? grid.isClearForDeck.bind(grid) : grid.isClearForBuilding.bind(grid);

  const pathTiles = grid.getReachablePathTiles();
  if (pathTiles.length === 0) {
    return [];
  }

  const heatLookup = new Map<string, number>();
  for (const hc of options.heatCells ?? []) {
    heatLookup.set(tileKey(hc.cellX, hc.cellY), hc.count);
  }

  const sameTypeCoords: TileXY[] = [];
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
      const footprintTiles: TileXY[] = [];

      for (const off of mask) {
        const cx = tx + off.dx;
        const cy = ty + off.dy;
        const t = grid.get(cx, cy);
        if (!t || (!options.acceptsFootprint && !clear(cx, cy, options.allowScenery))) {
          valid = false;
          break;
        }
        if (requireFlat && t.slope !== 0) {
          valid = false;
          break;
        }
        const effZ = options.allowDeck ? effectiveGroundZ(t) : groundTopZ(t);
        if (t.hasScenery) sceneryCount++;
        if (t.surfaceZ > maxGroundZ) maxGroundZ = t.surfaceZ;
        if (effZ > maxEffGroundZ) maxEffGroundZ = effZ;
        if (t.surfaceZ < minGroundZ) minGroundZ = t.surfaceZ;
        footprintTiles.push({ x: cx, y: cy });
      }

      if (!valid) continue;
      if (requireFlat && maxGroundZ !== minGroundZ) continue;
      if (options.maxRelief !== undefined && maxEffGroundZ - minGroundZ > options.maxRelief) {
        continue;
      }

      const baseZ = requireFlat && !options.allowDeck ? maxGroundZ : maxEffGroundZ;
      let nearestPathDist = Infinity;
      let nearestPathZ = baseZ;

      for (const pt of pathTiles) {
        const d = manhattan(pt, { x: tx, y: ty });
        if (d < nearestPathDist) {
          nearestPathDist = d;
          nearestPathZ = pt.pathZ;
        }
      }

      if (nearestPathDist > maxPathDist) continue;

      const cellX = Math.floor(tx / HEAT_CELL_TILES);
      const cellY = Math.floor(ty / HEAT_CELL_TILES);
      const localHeat = heatLookup.get(tileKey(cellX, cellY)) ?? 0;

      let duplicatePenalty = 0;
      for (const dup of sameTypeCoords) {
        const d = manhattan(dup, { x: tx, y: ty });
        if (d < 20) duplicatePenalty += (20 - d) * 4;
      }

      const heightDiffPenalty = Math.abs(baseZ - nearestPathZ) / HEIGHT_UNIT_Z;
      const relief = (options.allowDeck ? maxGroundZ : maxEffGroundZ) - minGroundZ;
      const reliefPenalty = (relief / HEIGHT_UNIT_Z) * 3;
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

  // Keep a comparable waterfront alternative visible even when dozens
  // of roadside stalls tie for the highest score.
  if (options.allowDeck && mask.length === 1 && rawCandidates.length > 2) {
    const wet = (site: CandidateSite) => site.tiles.some(t => grid.get(t.x, t.y)?.waterHeight);
    const onWater = wet(rawCandidates[0]!);
    let next = 2;
    for (let i = next; i < rawCandidates.length && next < 8; i++) {
      const candidate = rawCandidates[i]!;
      if (candidate.nearestPathDist > 3 || wet(candidate) === onWater) continue;
      rawCandidates.splice(i, 1);
      rawCandidates.splice(next++, 0, candidate);
    }
  }
  const selected: CandidateSite[] = [];
  for (const cand of rawCandidates) {
    if (selected.some((s) => manhattan(s, cand) < minSpacing)) continue;
    selected.push(cand);
    if (selected.length >= limit) break;
  }

  return selected;
}
