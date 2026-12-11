import {
  HEAT_CELL_TILES,
  TrackElemType,
  dirDelta,
  worldToTile,
  type GuestHeatCell,
  type RideTrackPieceInfo,
} from "@neuro-coaster/protocol";
import type { PieceTile } from "../solver/track-walker.ts";
import type { TileGrid } from "../world/tile-grid.ts";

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

/**
 * Scans the live park grid, guest heat map, and placed rides for high-excitement
 * spatial features: vertical loop eyes, busy midway headchoppers, water skims,
 * and neighboring track near-misses.
 */
export function scanSpatialAttractors(
  grid: TileGrid,
  existingTracks: readonly RideTrackPieceInfo[],
  heatCells: readonly GuestHeatCell[],
  excludeRideId?: number,
): SpatialAttractor[] {
  const attractors: SpatialAttractor[] = [];
  const heatLookup = new Map<string, number>();
  for (const hc of heatCells) {
    heatLookup.set(`${hc.cellX},${hc.cellY}`, hc.count);
  }

  // 1. Track-derived attractors: loop eyes + track near-misses
  for (const p of existingTracks) {
    const tx = worldToTile(p.x);
    const ty = worldToTile(p.y);

    if (p.type === E.LEFT_VERTICAL_LOOP || p.type === E.RIGHT_VERTICAL_LOOP) {
      // A vertical loop occupies ~4 tiles along `p.direction`; its hollow eye sits mid-loop
      const fwd = dirDelta(p.direction);
      const eyeX = tx + fwd.dx * 2;
      const eyeY = ty + fwd.dy * 2;
      attractors.push({
        kind: "loop_eye",
        x: eyeX,
        y: eyeY,
        minZ: p.z + 24,
        maxZ: p.z + 88,
        label: "★ Thread vertical loop",
        weight: 50,
        rideId: p.rideId,
      });
    }

    if (excludeRideId !== undefined && p.rideId === excludeRideId) {
      continue;
    }

    // Track near-miss zones alongside non-station coaster/track elements
    if (p.station === null) {
      attractors.push({
        kind: "track_near_miss",
        x: tx,
        y: ty,
        minZ: Math.max(16, p.z - 24),
        maxZ: p.z + 48,
        label: "★ Track near-miss",
        weight: 20,
        rideId: p.rideId,
      });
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
      } else if (t.waterHeight > t.surfaceZ && !t.hasTrack && !t.hasPath) {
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
      const maxTileOffset = a.kind === "loop_eye" || a.kind === "track_near_miss" ? 1 : 0;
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
