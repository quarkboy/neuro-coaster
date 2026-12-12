import {
  identifierStem,
  pathAdditionKind,
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CameraFocusParams,
  type LoadedObjectSummary,
  type TileXY,
  type PathLayer,
  type PathAdditionKind,
} from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../world/world-view.ts";
import { cleaningGraph, key as pathKey } from "../world/handyman.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep, emptyAreaPlan, type AreaPlan } from "./area-plan.ts";
import { furnishingDemand, queueKey, walkPaths, type PathSite } from "./furnishing-demand.ts";
import type { BuildStep } from "./build-plan.ts";

export const FURNISH_TARGET_TYPES = ["ride", "zone", "whole_park"] as const;
export type FurnishTargetType = (typeof FURNISH_TARGET_TYPES)[number];

export const FURNISH_PRIORITIES = ["auto", "comfort", "cleanliness"] as const;
export type FurnishPriority = (typeof FURNISH_PRIORITIES)[number];

export const FURNISH_ITEMS = [
  "benches",
  "bins",
  "benches_and_bins",
  "lamps",
  "queue_tvs",
  "fountains",
  "repair_vandalism",
] as const;
export type FurnishItemKind = (typeof FURNISH_ITEMS)[number];

export const FURNISH_STYLES = ["auto", "classic", "rustic", "playful"] as const;
export const FURNISH_MODES = ["add", "restyle", "remove"] as const;
export interface FurnishOptions {
  targetType: FurnishTargetType;
  targetId?: number;
  item: FurnishItemKind;
  priority?: FurnishPriority;
  style?: (typeof FURNISH_STYLES)[number];
  density?: import("./scenery.ts").DecorateDensity;
  mode?: (typeof FURNISH_MODES)[number];
}

const CHOICES: Record<Exclude<FurnishItemKind, "repair_vandalism">, PathAdditionKind[]> = {
  benches: ["bench"], bins: ["bin"], benches_and_bins: ["bench", "bin"],
  lamps: ["lamp"], queue_tvs: ["queueTv"], fountains: ["fountain"],
};

export interface PathAdditionPalette {
  fountain?: number;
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

// Order within a family matters. Resolve each category independently so a
// missing themed bin doesn't prevent the park from getting themed benches.
const STYLES = {
  classic: ["bench1", "litter1", "lamp1", "lamp2", "jumpfnt1", "qtv1"],
  rustic: ["benchlog", "benchstn", "medbench", "litterww", "littermn", "lamppir", "lamp3"],
  playful: ["benchspc", "benchpl", "benchstn", "littersp", "littermn", "lampdsy", "lamp4", "lamp2", "jumpsnw1"],
};

export function classifyPathAdditions(
  objects: readonly LoadedObjectSummary[], style: FurnishOptions["style"] = "auto",
  frequency = new Map<number, number>(), strict = false,
): PathAdditionPalette {
  const palette: PathAdditionPalette = {};
  const stems = style === "auto" ? STYLES.classic : STYLES[style];
  const rank = (obj: LoadedObjectSummary) => {
    const i = stems.indexOf(identifierStem(obj.identifier));
    return i < 0 ? Infinity : i;
  };
  const sorted = [...objects].sort((a, b) =>
    (style === "auto" ? (frequency.get(b.index) ?? 0) - (frequency.get(a.index) ?? 0) : 0) ||
    rank(a) - rank(b));
  for (const obj of sorted) {
    if (obj.availableToBuild === false || (strict && !Number.isFinite(rank(obj)))) continue;
    const kind = pathAdditionKind(obj);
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

function inScope(tile: TileXY, scope: AreaScope): boolean {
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

// Count steps on connected paths. Benches and bins can alternate every two
// steps, leaving intervening sites for lights. Each service has its own reach.
const SPACING = {
  light:  { bench: 8, bin: 8, lamp: 6, queueTv: 4, fountain: 10, mixed: 4 },
  medium: { bench: 4, bin: 4, lamp: 3, queueTv: 2, fountain: 6, mixed: 2 },
  lush:   { bench: 3, bin: 3, lamp: 2, queueTv: 1, fountain: 3, mixed: 1 },
} as const;
type Spacing = (typeof SPACING)[keyof typeof SPACING];
type Coverage = Map<PathLayer, Set<PathAdditionKind>>;

function markCoverage(grid: TileGrid, covered: Coverage, start: PathSite, kind: PathAdditionKind, spacing: Spacing): void {
  walkPaths(grid, [start], spacing[kind] - 1, (layer, distance) => {
    const blocked = covered.get(layer) ?? new Set<PathAdditionKind>();
    blocked.add(kind);
    if (distance < spacing.mixed && (kind === "bench" || kind === "bin")) {
      blocked.add("bench");
      blocked.add("bin");
    }
    covered.set(layer, blocked);
  });
}

/**
 * Plans footpath addition placements (benches, trash bins, lamps, queue TVs) or
 * vandalism repairs across a ride, zone, or whole park.
 */
export function planFurnishArea(
  grid: TileGrid,
  additionObjects: readonly LoadedObjectSummary[],
  world: DirectorWorldView,
  opts: FurnishOptions & { maxPlacements?: number },
): FurnishPlan {
  const scope = resolveAreaScope(opts.targetType, opts.targetId, world, grid);
  if (!scope) {
    return {
      ...emptyAreaPlan(opts.targetType, mapCentre(grid), targetNotFound(opts.targetType, opts.targetId)),
      itemCount: 0,
    };
  }

  const mode = opts.mode ?? "add";
  const repair = opts.item === "repair_vandalism";
  if (repair && mode !== "add") return emptyFurnish(scope, "Repair cannot be combined with removal or restyling.");
  if (mode === "restyle" && (!opts.style || opts.style === "auto")) {
    return emptyFurnish(scope, "Choose classic, rustic or playful to restyle existing furniture.");
  }
  const spacing = SPACING[opts.density ?? "medium"];
  const paths = grid.getPathTiles();
  const active = mode === "add" && !repair && grid.getParkEntranceTile() ? cleaningGraph(grid, []) : undefined;
  const accessible = (tile: TileXY, layer: PathLayer) => !active || active.get(pathKey(tile))?.layers?.has(layer);
  const frequency = new Map<number, number>();
  if (!opts.style || opts.style === "auto") {
    for (const tile of paths) {
      if (!tile.owned || !inScope(tile, scope)) continue;
      for (const layer of [tile, ...(tile.upperPaths ?? [])]) {
        if (!accessible(tile, layer)) continue;
        const id = layer.pathAdditionIndex;
        if (id !== undefined) frequency.set(id, (frequency.get(id) ?? 0) + 1);
      }
    }
  }
  const palette = classifyPathAdditions(additionObjects, opts.style, frequency, mode === "restyle");
  const maxPlacements = opts.maxPlacements ?? DEFAULT_MAX_PLACEMENTS;

  const requested = opts.item === "repair_vandalism" ? [] : CHOICES[opts.item];
  if (!repair && mode !== "remove" && requested.every(k => palette[k] === undefined)) {
    return emptyFurnish(scope, `No matching ${opts.item} available for ${opts.style ?? "auto"} style.`);
  }

  const buildable = new Set(additionObjects.filter(o => o.availableToBuild !== false).map(o => o.index));
  const kinds = new Map(additionObjects.map((obj) => [obj.index, pathAdditionKind(obj)]));
  const covered: Coverage = new Map();
  const pathTiles: PathSite[] = [];
  const lengths = new Map<string, number>();
  for (const tile of paths) {
    for (const layer of [tile, ...(tile.upperPaths ?? [])]) {
      if (!accessible(tile, layer)) continue;
      const site = { x: tile.x, y: tile.y, layer };
      const index = layer.pathAdditionIndex;
      // Include furniture outside the target so jobs in adjacent areas agree.
      const kind = layer.pathHasBin ? "bin" : index === undefined ? undefined : kinds.get(index);
      if (!repair && mode === "add" && kind) markCoverage(grid, covered, site, kind, spacing);
      const key = queueKey(layer);
      if (key) lengths.set(key, (lengths.get(key) ?? 0) + 1);
      if (!tile.owned) continue;
      // A linked queue can run well outside the station's local square.
      if (opts.item === "queue_tvs" && scope.kind === "ride") {
        if (layer.queueRideId !== opts.targetId) continue;
      } else if (!inScope(tile, scope)) continue;
      if (repair) {
        if (layer.pathAdditionBroken && index !== undefined && buildable.has(index)) pathTiles.push(site);
      } else if (mode !== "add") {
        if (index === undefined || !kind || !requested.includes(kind)) continue;
        if (mode === "remove" || (palette[kind] !== undefined && palette[kind] !== index)) pathTiles.push(site);
      } else if (!layer.pathHasAddition && !layer.pathHasBin && index === undefined && !layer.pathAdditionBroken &&
                 (layer.pathEdges !== 15 || opts.item === "fountains") && layer.pathIsQueue === (opts.item === "queue_tvs")) {
        pathTiles.push(site);
      }
    }
  }

  const steps: BuildStep[] = [];
  const tiles: TileXY[] = [];
  const hotspots = collectHotspots(world);
  const demand = furnishingDemand(grid, world, lengths);
  const candidates = pathTiles.map(site => ({
    site, score: demand(site), distance: scoreHotspotProximity(site, hotspots),
  }));
  // Rank each type separately. If a new bench covers another candidate,
  // its bin score is still valid. Under a tight budget the best sites go first.
  function ranked(kind: PathAdditionKind) {
    return candidates.filter(({ site }) => palette[kind] !== undefined &&
      (kind !== "bench" || site.layer.pathSlopeDir === null))
      .sort((a, b) => b.score[kind] - a.score[kind] || a.distance - b.distance)
      .reverse();
  }
  if (repair || mode !== "add") {
    candidates.sort((a, b) => b.score.lamp - a.score.lamp || a.distance - b.distance);
    for (const { site } of candidates.slice(0, maxPlacements)) {
      const index = site.layer.pathAdditionIndex!;
      if (mode === "remove") {
        const pt = { x: site.x, y: site.y };
        const z = site.layer.pathZ;
        steps.push(areaStep("furnish", pt, { action: "footpathadditionremove",
          args: { x: tileToWorld(pt.x), y: tileToWorld(pt.y), z } }, z));
        tiles.push(pt);
      } else {
        // Both repairs and replacements are single atomic in-place actions.
        const kind = site.layer.pathHasBin ? "bin" : kinds.get(index);
        pushPlace(steps, tiles, site, repair ? index : palette[kind!]!);
      }
    }
  } else {
    const lists = requested.map(kind => ({ kind, sites: ranked(kind) }));
    const favored = opts.priority === "comfort" ? "bench" : opts.priority === "cleanliness" ? "bin" : undefined;
    let previous: PathAdditionKind | undefined;
    let streak = 0;
    while (tiles.length < maxPlacements) {
      const available = lists.flatMap(({ kind, sites }) => {
        while (sites.length && covered.get(sites.at(-1)!.site.layer)?.has(kind)) sites.pop();
        const next = sites.at(-1);
        return next ? [{ site: next.site, kind, score: next.score[kind] }] : [];
      });
      if (!available.length) break;
      // A mixed order should deliver both services even when one hotspot
      // dominates. Explicit priorities lead two out of every three purchases.
      let best = available[0];
      if (available.length === 2) {
        const [bench, bin] = available;
        if (favored) {
          const order = favored === "bench" ? [bench, bench, bin] : [bin, bin, bench];
          best = order[tiles.length % 3];
        } else if (streak >= 2 || bench.score === bin.score) {
          best = previous === "bench" ? bin : bench;
        } else {
          best = bench.score > bin.score ? bench : bin;
        }
      }
      pushPlace(steps, tiles, best.site, palette[best.kind]!);
      markCoverage(grid, covered, best.site, best.kind, spacing);
      streak = best.kind === previous ? streak + 1 : 1;
      previous = best.kind;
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
    ...(tiles.length === 0 ? { missingReason: repair
      ? `No broken path additions with a known original object in ${scope.label}.`
      : mode !== "add" ? `No matching furniture to ${mode} in ${scope.label}.`
      : `No uncovered eligible path tiles in ${scope.label}.` } : {}),
  };
}

function emptyFurnish(scope: AreaScope, missingReason: string): FurnishPlan {
  return { ...emptyAreaPlan(scope.label, scopeCentre(scope), missingReason), itemCount: 0 };
}

function pushPlace(steps: BuildStep[], tiles: TileXY[], tile: PathSite, object: number): void {
  const pt = { x: tile.x, y: tile.y };
  steps.push(
    areaStep(
      "furnish",
      pt,
      {
        action: "footpathadditionplace",
        args: { x: tileToWorld(tile.x), y: tileToWorld(tile.y), z: tile.layer.pathZ, object },
      },
      tile.layer.pathZ,
    ),
  );
  tiles.push(pt);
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
