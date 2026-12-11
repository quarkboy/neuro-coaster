import {
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CameraFocusParams,
  type LoadedObjectSummary,
  type TileXY,
  type TileSummary,
} from "@neuro-coaster/protocol";
import { classifyObject, type ObjectKindRule } from "./object-kinds.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep, emptyAreaPlan, type AreaPlan } from "./area-plan.ts";
import type { BuildStep } from "./build-plan.ts";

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

export interface FurnishPlan extends AreaPlan {
  /** Number of distinct addition placements/repairs represented by `steps`. */
  itemCount: number;
}

const DEFAULT_MAX_PLACEMENTS = 36;
const LOCAL_RADIUS = 8;

const PATH_ADDITION_RULES: ReadonlyArray<ObjectKindRule<keyof PathAdditionPalette>> = [
  {
    kind: "bench",
    stems: ["bench1", "benchlog", "benchpl", "benchspc", "benchstn", "medbench"],
    words: /\b(bench(es)?|seats?)\b/i,
  },
  { kind: "bin", stems: ["litter1", "littermn", "littersp", "litterww"], words: /\b(litter|bins?|trash|rubbish)\b/i },
  {
    kind: "lamp",
    stems: ["lamp1", "lamp2", "lamp3", "lamp4", "lampdsy", "lamppir"],
    words: /\b(lamps?|lights?|lanterns?)\b/i,
  },
  { kind: "queueTv", stems: ["qtv1"], words: /\b(tv|television)s?\b/i },
];

/** Picks the first loaded bench, bin, lamp and queue TV out of the park's `footpath_addition` objects. */
export function classifyPathAdditions(objects: readonly LoadedObjectSummary[]): PathAdditionPalette {
  const palette: PathAdditionPalette = {};
  for (const obj of objects) {
    const kind = classifyObject(obj, PATH_ADDITION_RULES);
    if (kind !== undefined && palette[kind] === undefined) palette[kind] = obj.index;
  }
  return palette;
}

/** Resolves a ride, zone, entrance, or whole_park scope on `grid` / `world`. */
export function resolveAreaScope(
  targetType: FurnishTargetType | "entrance",
  targetId: number | undefined,
  world: DirectorWorldView,
  grid: TileGrid,
  rideTrackTiles?: readonly TileXY[],
): AreaScope | null {
  if (targetType === "ride") {
    if (targetId === undefined) return null;
    const ride = world.rides.find((r) => r.id === targetId);
    if (!ride) return null;
    const st = ride.stations[0];
    if (!st) return null;
    const seen = new Set<string>();
    const rideTiles: TileXY[] = [];
    for (const s of ride.stations) {
      const tx = worldToTile(s.x);
      const ty = worldToTile(s.y);
      const k = tileKey(tx, ty);
      if (!seen.has(k)) {
        seen.add(k);
        rideTiles.push({ x: tx, y: ty });
      }
    }
    if (rideTrackTiles) {
      for (const t of rideTrackTiles) {
        const k = tileKey(t.x, t.y);
        if (!seen.has(k)) {
          seen.add(k);
          rideTiles.push({ x: t.x, y: t.y });
        }
      }
    }
    const center =
      rideTiles.length > 0
        ? {
            x: Math.round(rideTiles.reduce((sum, t) => sum + t.x, 0) / rideTiles.length),
            y: Math.round(rideTiles.reduce((sum, t) => sum + t.y, 0) / rideTiles.length),
          }
        : { x: worldToTile(st.x), y: worldToTile(st.y) };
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
      ...emptyAreaPlan(opts.targetType, mapCentre(grid), targetNotFound(opts.targetType, opts.targetId)),
      itemCount: 0,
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

  const steps: BuildStep[] = [];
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
      const tile = { x: t.x, y: t.y };
      steps.push(
        areaStep("demolish", tile, { action: "footpathadditionremove", args: { x: wx, y: wy, z: t.pathZ } }, t.pathZ),
        areaStep("furnish", tile, { action: "footpathadditionplace", args: { x: wx, y: wy, z: t.pathZ, object } }, t.pathZ),
      );
      tiles.push(tile);
    }
    return {
      steps,
      followUpSteps: [],
      groupSize: 2,
      itemCount: tiles.length,
      focus: focusFromTiles(tiles, scope.center),
      tiles,
      label: scope.label,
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
      pushPlace(steps, tiles, placedCoords, t, palette.queueTv!);
      continue;
    }

    if (t.pathIsQueue) continue;

    if (opts.item === "benches") {
      if (t.pathSlopeDir !== null) continue;
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(steps, tiles, placedCoords, t, palette.bench!);
    } else if (opts.item === "bins") {
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(steps, tiles, placedCoords, t, palette.bin!);
    } else if (opts.item === "lamps") {
      if (!isSpacedFrom(t, placedCoords, minSpacing)) continue;
      pushPlace(steps, tiles, placedCoords, t, palette.lamp!);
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
        pushPlace(steps, tiles, placedCoords, t, chosen);
      }
    }
  }

  return {
    steps,
    followUpSteps: [],
    groupSize: 1,
    itemCount: tiles.length,
    focus: focusFromTiles(tiles, scope.center),
    tiles,
    label: scope.label,
    ...(tiles.length === 0 ? { missingReason: `No eligible empty path tiles found in ${scope.label}.` } : {}),
  };
}

function emptyFurnish(scope: AreaScope, missingReason: string): FurnishPlan {
  return { ...emptyAreaPlan(scope.label, scopeCentre(scope), missingReason), itemCount: 0 };
}

function pushPlace(steps: BuildStep[], tiles: TileXY[], placed: TileXY[], tile: TileSummary, object: number): void {
  const pt = { x: tile.x, y: tile.y };
  steps.push(
    areaStep(
      "furnish",
      pt,
      {
        action: "footpathadditionplace",
        args: { x: tileToWorld(tile.x), y: tileToWorld(tile.y), z: tile.pathZ, object },
      },
      tile.pathZ,
    ),
  );
  tiles.push(pt);
  placed.push(pt);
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

function focusFromTiles(tiles: readonly TileXY[], fallback: TileXY): CameraFocusParams {
  const ref = tiles[0] ?? fallback;
  return { x: tileToWorld(ref.x), y: tileToWorld(ref.y) };
}
