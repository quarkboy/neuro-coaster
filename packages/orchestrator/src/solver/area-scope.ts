import {
  pointKey,
  tileKey,
  tileToWorld,
  worldToTile,
  type CameraFocusParams,
  type TileSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import type { DirectorWorldView } from "../world/world-view.ts";

/** The part of the park a landscaping or furnishing job covers. */
export interface AreaScope {
  kind: "ride" | "zone" | "entrance" | "whole_park";
  center: TileXY;
  radius: number;
  label: string;
  /** Stations, plus the track when its tiles are supplied. Empty unless `kind` is "ride". */
  rideTiles: TileXY[];
}

const LOCAL_RADIUS = 8;
/** Decorations stay this close to the track of a ride that covers several tiles. */
const TRACK_MARGIN = 4;

/** Resolves a ride, zone, entrance, or whole_park scope on `grid` / `world`. */
export function resolveAreaScope(
  targetType: AreaScope["kind"],
  targetId: number | undefined,
  world: DirectorWorldView,
  grid: TileGrid,
  rideTrackTiles?: readonly TileXY[],
): AreaScope | null {
  if (targetType === "ride") {
    if (targetId === undefined) return null;
    const ride = world.rides.find((r) => r.id === targetId);
    if (!ride?.stations.length) return null;
    const seen = new Set<string>();
    const rideTiles: TileXY[] = [];
    const stations = ride.stations.map((s) => ({ x: worldToTile(s.x), y: worldToTile(s.y) }));
    for (const { x, y } of [...stations, ...(rideTrackTiles ?? [])]) {
      if (seen.has(tileKey(x, y))) continue;
      seen.add(tileKey(x, y));
      rideTiles.push({ x, y });
    }
    const center = {
      x: Math.round(rideTiles.reduce((sum, t) => sum + t.x, 0) / rideTiles.length),
      y: Math.round(rideTiles.reduce((sum, t) => sum + t.y, 0) / rideTiles.length),
    };
    return {
      kind: "ride",
      center,
      radius: LOCAL_RADIUS,
      label: `${ride.name} (#${ride.id})`,
      rideTiles,
    };
  }

  if (targetType === "zone") {
    if (targetId === undefined) return null;
    const zone = world.analysis.zones.find((z) => z.id === targetId);
    if (!zone) return null;
    return {
      kind: "zone",
      center: { x: zone.centerX, y: zone.centerY },
      radius: LOCAL_RADIUS,
      label: `Zone #${zone.id} (${zone.name})`,
      rideTiles: [],
    };
  }

  if (targetType === "entrance") {
    const ent = grid.getParkEntranceTile();
    if (!ent) return null;
    return {
      kind: "entrance",
      center: { x: ent.x, y: ent.y },
      radius: LOCAL_RADIUS,
      label: "Park Entrance",
      rideTiles: [],
    };
  }

  const bounds = grid.getOwnedBounds() ?? { minX: 0, maxX: grid.width - 1, minY: 0, maxY: grid.height - 1 };
  return {
    kind: "whole_park",
    center: {
      x: Math.floor((bounds.minX + bounds.maxX) / 2),
      y: Math.floor((bounds.minY + bounds.maxY) / 2),
    },
    radius: Infinity,
    label: world.snapshot.parkName,
    rideTiles: [],
  };
}

/** Camera target for the middle of the map, used when a target cannot be found. */
export function mapCentre(grid: TileGrid): CameraFocusParams {
  return { x: tileToWorld(Math.floor(grid.width / 2)), y: tileToWorld(Math.floor(grid.height / 2)) };
}

export function scopeCentre(scope: AreaScope): CameraFocusParams {
  return { x: tileToWorld(scope.center.x), y: tileToWorld(scope.center.y) };
}

export function targetNotFound(targetType: string, targetId: number | undefined): string {
  return `Target ${targetType}${targetId !== undefined ? ` #${targetId}` : ""} was not found.`;
}

/** The tiles distances are measured from, and how far from them the job reaches. */
export function scopeAnchors(scope: AreaScope): { anchors: TileXY[]; radius: number } {
  const anchors = scope.rideTiles.length ? scope.rideTiles : [scope.center];
  return { anchors, radius: anchors.length > 1 ? TRACK_MARGIN : scope.radius };
}

/** Owned tiles the job reaches, each listed once. */
export function ownedTilesInScope(grid: TileGrid, scope: AreaScope): TileSummary[] {
  const { anchors, radius } = scopeAnchors(scope);
  const found = new Map<string, TileSummary>();
  for (const a of anchors) for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius + Math.abs(dx); dy <= radius - Math.abs(dx); dy++) {
      const t = grid.get(a.x + dx, a.y + dy);
      if (t?.owned) found.set(pointKey(t), t);
    }
  }
  return [...found.values()];
}
