import {
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CameraFocusParams,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileXY,
  type TileSummary,
} from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../director/presenter.ts";
import type { TileGrid } from "../world/tile-grid.ts";

export const FURNISH_TARGET_TYPES = ["ride", "zone", "whole_park"] as const;
export type FurnishTargetType = (typeof FURNISH_TARGET_TYPES)[number];

export const FURNISH_ITEMS = [
  "benches",
  "bins",
  "benches_and_bins",
  "lamps",
  "queue_tvs",
  "repair_vandalism",
] as const;
export type FurnishItemKind = (typeof FURNISH_ITEMS)[number];

export interface PathAdditionPalette {
  bench?: number;
  bin?: number;
  lamp?: number;
  queueTv?: number;
}

export interface AreaScope {
  kind: FurnishTargetType | "entrance";
  center: TileXY;
  radius: number;
  label: string;
  rideTiles: TileXY[];
}

export interface FurnishPlan {
  calls: EngineActionCall[];
  /** Number of distinct addition placements/repairs represented by `calls`. */
  itemCount: number;
  focus: CameraFocusParams;
  tiles: TileXY[];
  targetLabel: string;
  missingReason?: string;
}

const DEFAULT_MAX_PLACEMENTS = 36;
const LOCAL_RADIUS = 8;

/** Matches loaded `footpath_addition` objects into bench, bin, lamp, and queue TV slots. */
export function classifyPathAdditions(objects: readonly LoadedObjectSummary[]): PathAdditionPalette {
  const palette: PathAdditionPalette = {};
  for (const obj of objects) {
    const text = `${obj.identifier} ${obj.legacyIdentifier ?? ""} ${obj.name}`;
    if (palette.bench === undefined && /bench/i.test(text)) {
      palette.bench = obj.index;
    } else if (palette.bin === undefined && /litter|bin|trash/i.test(text)) {
      palette.bin = obj.index;
    } else if (palette.lamp === undefined && /lamp|light/i.test(text)) {
      palette.lamp = obj.index;
    } else if (palette.queueTv === undefined && /qtv|queue.*tv|tv/i.test(text)) {
      palette.queueTv = obj.index;
    }
  }
  return palette;
}

/** Resolves a ride, zone, entrance, or whole_park scope on `grid` / `world`. */
export function resolveAreaScope(
  targetType: FurnishTargetType | "entrance",
  targetId: number | undefined,
  world: DirectorWorldView,
  grid: TileGrid,
): AreaScope | null {
  if (targetType === "ride") {
    if (targetId === undefined) return null;
    const ride = world.rides.find((r) => r.id === targetId);
    if (!ride) return null;
    const st = ride.stations[0];
    if (!st) return null;
    const center = { x: worldToTile(st.x), y: worldToTile(st.y) };
    return {
      kind: "ride",
      center,
      radius: LOCAL_RADIUS,
      label: `${ride.name} (#${ride.id})`,
      rideTiles: ride.stations.map((s) => ({ x: worldToTile(s.x), y: worldToTile(s.y) })),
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

function inScope(tile: TileSummary, scope: AreaScope): boolean {
  if (!Number.isFinite(scope.radius)) return true;
  return (
    Math.abs(tile.x - scope.center.x) <= scope.radius &&
    Math.abs(tile.y - scope.center.y) <= scope.radius
  );
}

function collectHotspots(world: DirectorWorldView): TileXY[] {
  const spots: TileXY[] = [];
  for (const r of world.rides) {
    for (const st of r.stations) {
      spots.push({ x: worldToTile(st.x), y: worldToTile(st.y) });
    }
  }
  return spots;
}

function scoreHotspotProximity(tile: TileXY, hotspots: readonly TileXY[]): number {
  let best = Infinity;
  for (const h of hotspots) {
    const d = manhattan(tile, h);
    if (d < best) best = d;
  }
  return best;
}

function isSpacedFrom(tile: TileXY, placed: readonly TileXY[], minDist: number): boolean {
  for (const p of placed) {
    if (manhattan(tile, p) < minDist) return false;
  }
  return true;
}

/**
 * Plans footpath addition placements (benches, trash bins, lamps, queue TVs) or
 * vandalism repairs across a ride, zone, or whole park.
 */
export function planFurnishArea(
  grid: TileGrid,
  additionObjects: readonly LoadedObjectSummary[],
  world: DirectorWorldView,
  opts: {
    targetType: FurnishTargetType;
    targetId?: number;
    item: FurnishItemKind;
    maxPlacements?: number;
  },
): FurnishPlan {
  const scope = resolveAreaScope(opts.targetType, opts.targetId, world, grid);
  if (!scope) {
    return {
      calls: [],
      itemCount: 0,
      focus: { x: tileToWorld(Math.floor(grid.width / 2)), y: tileToWorld(Math.floor(grid.height / 2)) },
      tiles: [],
      targetLabel: opts.targetType,
      missingReason: `Target ${opts.targetType}${opts.targetId !== undefined ? ` #${opts.targetId}` : ""} was not found.`,
    };
  }

  const palette = classifyPathAdditions(additionObjects);
  const maxPlacements = opts.maxPlacements ?? DEFAULT_MAX_PLACEMENTS;

  if (opts.item === "benches" && palette.bench === undefined) {
    return emptyFurnish(scope, "No bench footpath addition object is loaded in this park.");
  }
  if (opts.item === "bins" && palette.bin === undefined) {
    return emptyFurnish(scope, "No litter bin footpath addition object is loaded in this park.");
  }
  if (opts.item === "benches_and_bins" && palette.bench === undefined && palette.bin === undefined) {
    return emptyFurnish(scope, "No bench or litter bin footpath addition objects are loaded in this park.");
  }
  if (opts.item === "lamps" && palette.lamp === undefined) {
    return emptyFurnish(scope, "No lamp footpath addition object is loaded in this park.");
  }
  if (opts.item === "queue_tvs" && palette.queueTv === undefined) {
    return emptyFurnish(scope, "No Queue TV footpath addition object is loaded in this park.");
  }
  if (opts.item === "repair_vandalism" && palette.bench === undefined && palette.bin === undefined && palette.lamp === undefined) {
    return emptyFurnish(scope, "No bench/bin/lamp objects available to replace vandalized additions.");
  }

  const hotspots = collectHotspots(world);
  const pathTiles: TileSummary[] = [];
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (!t || !t.owned || !t.hasPath || !inScope(t, scope)) continue;
      pathTiles.push(t);
    }
  }

  const calls: EngineActionCall[] = [];
  const tiles: TileXY[] = [];

  if (opts.item === "repair_vandalism") {
    const broken = pathTiles.filter((t) => t.pathAdditionBroken);
    if (broken.length === 0) {
      return emptyFurnish(scope, `No broken footpath additions found in ${scope.label}.`);
    }
    const replacement = palette.bench ?? palette.bin ?? palette.lamp!;
    for (const t of broken.slice(0, maxPlacements)) {
      const wx = tileToWorld(t.x);
      const wy = tileToWorld(t.y);
      const object = t.pathSlopeDir === null ? replacement : (palette.bin ?? palette.lamp ?? replacement);
      calls.push({ action: "footpathadditionremove", args: { x: wx, y: wy, z: t.pathZ } });
      calls.push({ action: "footpathadditionplace", args: { x: wx, y: wy, z: t.pathZ, object } });
      tiles.push({ x: t.x, y: t.y });
    }
    return {
      calls,
      itemCount: tiles.length,
      focus: focusFromTiles(tiles, scope.center),
      tiles,
      targetLabel: scope.label,
    };
  }

  // Sort eligible path tiles closest to stations/rides (and in checkerboard order for aesthetics)
  const sortedPaths = [...pathTiles].sort((a, b) => {
    const da = scoreHotspotProximity(a, hotspots);
    const db = scoreHotspotProximity(b, hotspots);
    return da - db || a.y - b.y || a.x - b.x;
  });

  const placedCoords: TileXY[] = [];
  const minSpacing = opts.item === "lamps" ? 3 : 2;
  let wantBenchNext = true;

  for (const t of sortedPaths) {
    if (tiles.length >= maxPlacements) break;
    if (t.pathHasAddition) continue;

    if (opts.item === "queue_tvs") {
      if (!t.pathIsQueue) continue;
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(calls, tiles, placedCoords, t, palette.queueTv!);
      continue;
    }

    if (t.pathIsQueue) continue;

    if (opts.item === "benches") {
      if (t.pathSlopeDir !== null) continue;
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(calls, tiles, placedCoords, t, palette.bench!);
    } else if (opts.item === "bins") {
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(calls, tiles, placedCoords, t, palette.bin!);
    } else if (opts.item === "lamps") {
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(calls, tiles, placedCoords, t, palette.lamp!);
    } else if (opts.item === "benches_and_bins") {
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      let chosen: number | undefined;
      if (wantBenchNext && t.pathSlopeDir === null && palette.bench !== undefined) {
        chosen = palette.bench;
        wantBenchNext = false;
      } else if (palette.bin !== undefined) {
        chosen = palette.bin;
        wantBenchNext = true;
      } else if (t.pathSlopeDir === null && palette.bench !== undefined) {
        chosen = palette.bench;
      }
      if (chosen !== undefined) {
        pushPlace(calls, tiles, placedCoords, t, chosen);
      }
    }
  }

  return {
    calls,
    itemCount: tiles.length,
    focus: focusFromTiles(tiles, scope.center),
    tiles,
    targetLabel: scope.label,
    ...(tiles.length === 0 ? { missingReason: `No eligible empty path tiles found in ${scope.label}.` } : {}),
  };
}

function emptyFurnish(scope: AreaScope, missingReason: string): FurnishPlan {
  return {
    calls: [],
    itemCount: 0,
    focus: { x: tileToWorld(scope.center.x), y: tileToWorld(scope.center.y) },
    tiles: [],
    targetLabel: scope.label,
    missingReason,
  };
}

function pushPlace(
  calls: EngineActionCall[],
  tiles: TileXY[],
  placed: TileXY[],
  tile: TileSummary,
  object: number,
): void {
  calls.push({
    action: "footpathadditionplace",
    args: {
      x: tileToWorld(tile.x),
      y: tileToWorld(tile.y),
      z: tile.pathZ,
      object,
    },
  });
  const pt = { x: tile.x, y: tile.y };
  tiles.push(pt);
  placed.push(pt);
}

function focusFromTiles(tiles: readonly TileXY[], fallback: TileXY): CameraFocusParams {
  const ref = tiles[0] ?? fallback;
  return { x: tileToWorld(ref.x), y: tileToWorld(ref.y) };
}
