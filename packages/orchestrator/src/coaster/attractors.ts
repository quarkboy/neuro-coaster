import {
  CLEARANCE_Z,
  HEAT_CELL_TILES,
  TrackElemType,
  rotateXY,
  worldToTile,
  type GuestHeatCell,
  type RideTrackPieceInfo,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { PieceTile } from "../solver/track-walker.ts";
import { hasWater, type TileGrid } from "../world/tile-grid.ts";

export type AttractorKind = "loop_eye" | "midway_headchopper" | "water_skim" | "track_near_miss";

export interface SpatialAttractor {
  kind: AttractorKind;
  x: number;
  y: number;
  minZ: number;
  maxZ: number;
  label: string;
  weight: number;
  rideId?: number;
}

export interface AttractorHit {
  kind: AttractorKind;
  badge: string;
  score: number;
}

const E = TrackElemType;

/** Tiles a placed piece occupies. Without the piece's geometry, only the tile it starts on. */
function placedPieceTiles(p: RideTrackPieceInfo, segmentsByType: ReadonlyMap<number, TrackSegmentInfo>): PieceTile[] {
  const seg = segmentsByType.get(p.type);
  const first = seg?.elements[0];
  if (!seg || !first) {
    return [{ x: worldToTile(p.x), y: worldToTile(p.y), lowZ: p.z, highZ: p.z + CLEARANCE_Z }];
  }
  // A placed piece reports the height of its first element.
  return seg.elements.map((el) => {
    const off = rotateXY(el.x, el.y, p.direction & 3);
    const lowZ = p.z - first.z + el.z;
    return { x: worldToTile(p.x + off.x), y: worldToTile(p.y + off.y), lowZ, highZ: lowZ + CLEARANCE_Z };
  });
}

/**
 * The hollow of a vertical loop: every tile the loop crosses twice, once on
 * the way in or out and once over the top, with the gap between the two.
 */
function loopEyes(tiles: readonly PieceTile[]): PieceTile[] {
  const byTile = new Map<string, PieceTile[]>();
  for (const t of tiles) {
    const key = `${t.x},${t.y}`;
    byTile.set(key, [...(byTile.get(key) ?? []), t]);
  }
  const eyes: PieceTile[] = [];
  for (const stack of byTile.values()) {
    if (stack.length < 2) continue;
    const bottom = stack.reduce((a, b) => (a.lowZ <= b.lowZ ? a : b));
    const top = stack.reduce((a, b) => (a.lowZ >= b.lowZ ? a : b));
    // A track fits through only if the gap is a full clearance tall.
    if (top.lowZ - bottom.highZ >= CLEARANCE_Z) {
      eyes.push({ x: bottom.x, y: bottom.y, lowZ: bottom.highZ, highZ: top.lowZ });
    }
  }
  return eyes;
}

/**
 * Scans the live park grid, guest heat map, and placed rides for high-excitement
 * spatial features: vertical loop eyes, busy midway headchoppers, water skims,
 * and neighboring track near-misses. Track features come from each piece's
 * real footprint, taken from `segmentsByType`.
 */
export function scanSpatialAttractors(
  grid: TileGrid,
  existingTracks: readonly RideTrackPieceInfo[],
  heatCells: readonly GuestHeatCell[],
  segmentsByType: ReadonlyMap<number, TrackSegmentInfo>,
  excludeRideId?: number,
): SpatialAttractor[] {
  const attractors: SpatialAttractor[] = [];
  const heatLookup = new Map<string, number>();
  for (const hc of heatCells) {
    heatLookup.set(`${hc.cellX},${hc.cellY}`, hc.count);
  }

  // 1. Track-derived attractors: loop eyes + track near-misses
  for (const p of existingTracks) {
    const tiles = placedPieceTiles(p, segmentsByType);

    if (p.type === E.LEFT_VERTICAL_LOOP || p.type === E.RIGHT_VERTICAL_LOOP) {
      for (const eye of loopEyes(tiles)) {
        attractors.push({
          kind: "loop_eye",
          x: eye.x,
          y: eye.y,
          minZ: eye.lowZ,
          maxZ: eye.highZ,
          label: "★ Thread vertical loop",
          weight: 50,
          rideId: p.rideId,
        });
      }
    }

    if (excludeRideId !== undefined && p.rideId === excludeRideId) {
      continue;
    }

    // Track near-miss zones alongside non-station coaster/track elements
    if (p.station === null) {
      for (const tile of tiles) {
        attractors.push({
          kind: "track_near_miss",
          x: tile.x,
          y: tile.y,
          minZ: Math.max(16, tile.lowZ - 24),
          maxZ: tile.lowZ + 48,
          label: "★ Track near-miss",
          weight: 20,
          rideId: p.rideId,
        });
      }
    }
  }

  // 2. Midway headchoppers & water skims from TileGrid
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (!t || !t.owned) continue;

      if (t.hasPath && !t.pathIsQueue && !t.hasEntrance) {
        const heat = heatLookup.get(`${Math.floor(x / HEAT_CELL_TILES)},${Math.floor(y / HEAT_CELL_TILES)}`) ?? 0;
        attractors.push({
          kind: "midway_headchopper",
          x,
          y,
          minZ: t.pathZ + 32,
          maxZ: t.pathZ + 64,
          label: "★ Midway headchopper",
          weight: 22 + Math.min(12, Math.floor(heat / 5)),
        });
      } else if (hasWater(t) && !t.hasTrack && !t.hasPath) {
        attractors.push({
          kind: "water_skim",
          x,
          y,
          minZ: t.waterHeight + 8,
          maxZ: t.waterHeight + 32,
          label: "★ Water skim",
          weight: 26,
        });
      }
    }
  }

  return attractors;
}

/**
 * Evaluates whether a candidate macro element's tiles hit any spatial attractor
 * (loop interlocking, midway headchopper, water skim, or neighbor near-miss).
 */
export function evaluateMacroAttractors(
  walkedTiles: readonly PieceTile[],
  attractors: readonly SpatialAttractor[],
): AttractorHit | null {
  let best: AttractorHit | null = null;

  for (const tile of walkedTiles) {
    for (const a of attractors) {
      const dx = Math.abs(tile.x - a.x);
      const dy = Math.abs(tile.y - a.y);
      // A near-miss is a pass alongside; everything else has to be on the tile itself.
      const maxTileOffset = a.kind === "track_near_miss" ? 1 : 0;
      if (dx > maxTileOffset || dy > maxTileOffset) continue;
      if (tile.highZ <= a.minZ || tile.lowZ >= a.maxZ) continue;

      const bonus = dx === 0 && dy === 0 ? 5 : 0;
      const score = a.weight + bonus;
      if (!best || score > best.score) {
        best = {
          kind: a.kind,
          badge: a.label,
          score,
        };
      }
    }
  }

  return best;
}
