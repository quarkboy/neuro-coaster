import {
  DIR_DELTAS,
  SmallSceneryFlag,
  manhattan,
  tileToWorld,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { classifyObject, identifierStem, isStockObject, type ObjectKindRule } from "./object-kinds.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep, emptyAreaPlan, type AreaPlan } from "./area-plan.ts";
import type { BuildStep } from "./build-plan.ts";
import { mapCentre, resolveAreaScope, scopeCentre, targetNotFound } from "./upkeep.ts";

export const DECORATE_TARGET_TYPES = ["ride", "zone", "entrance"] as const;
export type DecorateTargetType = (typeof DECORATE_TARGET_TYPES)[number];

export const DECORATE_DENSITIES = ["light", "medium", "lush"] as const;
export type DecorateDensity = (typeof DECORATE_DENSITIES)[number];

export interface DecoratePlan extends AreaPlan {
  styleUsed: string;
  availableStyles: string[];
}

const DENSITY_LIMITS: Record<DecorateDensity, { maxItems: number; minSpacing: number }> = {
  light: { maxItems: 10, minSpacing: 2 },
  medium: { maxItems: 20, minSpacing: 1 },
  lush: { maxItems: 32, minSpacing: 1 },
};

/** Themed styles, by the stock scenery groups that make each one up. */
const THEME_RULES: ReadonlyArray<ObjectKindRule<string>> = [
  { kind: "medieval", stems: ["scgmedie", "scgmediv"], words: /\b(medieval|castle|knight|tudor)\b/i },
  { kind: "spooky", stems: ["scgspook", "scghallo"], words: /\b(spooky|creepy|horror|halloween|haunted)\b/i },
  { kind: "pirate", stems: ["scgpirat"], words: /\bpirates?\b/i },
  { kind: "sci_fi", stems: ["scgspace", "scgfutur", "scgmart"], words: /\b(sci[- ]?fi|space|martian|future|futuristic)\b/i },
  { kind: "egyptian", stems: ["scgegypt"], words: /\b(egypt(ian)?|pyramid|pharaoh)\b/i },
  { kind: "mine", stems: ["scgmine", "scgwwest"], words: /\b(mine|mining|wild west|western)\b/i },
  { kind: "jungle", stems: ["scgjungl"], words: /\b(jungle|safari|tropical)\b/i },
  { kind: "wonderland", stems: ["scgwond", "scgcandy"], words: /\b(wonderland|candy|fairy)\b/i },
  { kind: "classical", stems: ["scgclass", "scgmytho"], words: /\b(classical|roman|greek)\b/i },
  { kind: "abstract", stems: ["scgabstr"], words: /\b(abstract|geometric)\b/i },
];

const TREE_GROUP_STEMS: ReadonlySet<string> = new Set(["scgtrees", "scgshrub"]);
const GARDEN_GROUP_STEMS: ReadonlySet<string> = new Set(["scggardn"]);

const hasFlag = (obj: LoadedObjectSummary, flag: number): boolean => ((obj.flags ?? 0) & flag) !== 0;

function inGroup(obj: LoadedObjectSummary, stems: ReadonlySet<string>): boolean {
  return (obj.sceneryGroups ?? []).some((g) => stems.has(identifierStem(g)));
}

/** For a custom object only: whether its name contains one of `words`. Stock objects are known by flag and group. */
function customNamed(obj: LoadedObjectSummary, words: RegExp): boolean {
  return !isStockObject(obj) && words.test(obj.name);
}

function isFountain(obj: LoadedObjectSummary): boolean {
  return (
    hasFlag(obj, SmallSceneryFlag.IS_FOUNTAIN | SmallSceneryFlag.IS_CUPID_FOUNTAIN) ||
    customNamed(obj, /\bfountains?\b/i)
  );
}

function isTreeOrShrub(obj: LoadedObjectSummary): boolean {
  if (isFountain(obj)) return false;
  return (
    hasFlag(obj, SmallSceneryFlag.IS_TREE) ||
    inGroup(obj, TREE_GROUP_STEMS) ||
    customNamed(obj, /\b(trees?|shrubs?|bush(es)?|hedges?|palms?|cactus|cacti)\b/i)
  );
}

function isGardenOrFlower(obj: LoadedObjectSummary): boolean {
  return (
    hasFlag(obj, SmallSceneryFlag.CAN_WITHER) ||
    inGroup(obj, GARDEN_GROUP_STEMS) ||
    customNamed(obj, /\b(flowers?|gardens?|roses?|tulips?|topiary)\b/i)
  );
}

/** Returns scenery styles supported by the scenario's currently loaded small scenery and scenery groups. */
export function listAvailableSceneryStyles(
  smallScenery: readonly LoadedObjectSummary[],
  sceneryGroups: readonly LoadedObjectSummary[],
): string[] {
  const styles = new Set<string>(["auto"]);
  if (smallScenery.some(isTreeOrShrub)) styles.add("trees");
  if (smallScenery.some(isGardenOrFlower)) styles.add("gardens");
  if (smallScenery.some(isFountain)) styles.add("fountains");

  for (const group of sceneryGroups) {
    const theme = classifyObject(group, THEME_RULES);
    if (theme) styles.add(theme);
  }
  return [...styles];
}

function selectSceneryObjects(
  style: string,
  smallScenery: readonly LoadedObjectSummary[],
  sceneryGroups: readonly LoadedObjectSummary[],
): { items: LoadedObjectSummary[]; styleUsed: string } {
  const affordable = smallScenery.filter((o) => (o.price ?? 10) >= 0 && (o.price ?? 10) <= 600);
  const pool = affordable.length > 0 ? affordable : [...smallScenery];
  const normalized = style.trim().toLowerCase().replace(/[\s-]+/g, "_");

  if (normalized === "trees") {
    const trees = pool.filter(isTreeOrShrub);
    if (trees.length > 0) return { items: trees, styleUsed: "trees" };
  }
  if (normalized === "gardens") {
    const gardens = pool.filter(isGardenOrFlower);
    if (gardens.length > 0) return { items: gardens, styleUsed: "gardens" };
  }
  if (normalized === "fountains") {
    const fountains = pool.filter(isFountain);
    if (fountains.length > 0) return { items: fountains, styleUsed: "fountains" };
  }

  const theme = THEME_RULES.find((r) => r.kind === normalized);
  if (theme) {
    const matchingGroups = sceneryGroups.filter((g) => classifyObject(g, THEME_RULES) === theme.kind);
    const groupIds = new Set(matchingGroups.flatMap((g) => g.items ?? []));
    const groupRefs = new Set(matchingGroups.map((g) => g.identifier));
    const themed = pool.filter(
      (o) =>
        groupIds.has(o.identifier) ||
        (o.sceneryGroups ?? []).some((sg) => groupRefs.has(sg)) ||
        customNamed(o, theme.words),
    );
    if (themed.length > 0) return { items: themed, styleUsed: theme.kind };
  }

  // Fallback "auto": evergreen non-withering trees + shrubs + non-withering props
  const evergreen = pool.filter((o) => ((o.flags ?? 0) & SmallSceneryFlag.CAN_WITHER) === 0);
  const preferred = evergreen.filter((o) => isTreeOrShrub(o) || isFountain(o));
  return {
    items: preferred.length > 0 ? preferred : evergreen.length > 0 ? evergreen : pool,
    styleUsed: "auto",
  };
}

function isPathDeadEndAdjacent(grid: TileGrid, tile: TileSummary): boolean {
  for (const { dx, dy } of DIR_DELTAS) {
    const nb = grid.get(tile.x + dx, tile.y + dy);
    if (!nb || !nb.hasPath || nb.pathIsQueue) continue;
    // Count how many clear non-scenery neighbors that path tile still has
    let openSides = 0;
    for (const d2 of DIR_DELTAS) {
      const p2 = grid.get(nb.x + d2.dx, nb.y + d2.dy);
      if (p2 && p2.owned && !p2.hasTrack && !p2.hasEntrance && !p2.hasScenery) {
        openSides++;
      }
    }
    if (openSides <= 1) return true;
  }
  return false;
}

/**
 * Plans small-scenery landscaping around a ride, zone, or park entrance using
 * only unlocked scenario scenery objects.
 */
export function planDecorateArea(
  grid: TileGrid,
  smallScenery: readonly LoadedObjectSummary[],
  sceneryGroups: readonly LoadedObjectSummary[],
  world: DirectorWorldView,
  opts: {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    rideTrackTiles?: readonly TileXY[];
  },
): DecoratePlan {
  const availableStyles = listAvailableSceneryStyles(smallScenery, sceneryGroups);
  const scope = resolveAreaScope(opts.targetType, opts.targetId, world, grid, opts.rideTrackTiles);
  if (!scope) {
    return {
      ...emptyAreaPlan(opts.targetType, mapCentre(grid), targetNotFound(opts.targetType, opts.targetId)),
      styleUsed: opts.style,
      availableStyles,
    };
  }

  if (smallScenery.length === 0) {
    return {
      ...emptyAreaPlan(scope.label, scopeCentre(scope), "No small scenery objects are loaded in this park."),
      styleUsed: opts.style,
      availableStyles,
    };
  }

  const { items, styleUsed } = selectSceneryObjects(opts.style, smallScenery, sceneryGroups);
  const { maxItems, minSpacing } = DENSITY_LIMITS[opts.density];

  const anchors = scope.rideTiles.length > 0 ? scope.rideTiles : [scope.center];
  const trackHugging = opts.targetType === "ride" && anchors.length > 1;
  const maxAnchorDist = trackHugging ? 4 : scope.radius;
  const minX = trackHugging
    ? Math.max(1, Math.min(...anchors.map((a) => a.x)) - maxAnchorDist)
    : Math.max(1, scope.center.x - scope.radius);
  const maxX = trackHugging
    ? Math.min(grid.width - 2, Math.max(...anchors.map((a) => a.x)) + maxAnchorDist)
    : Math.min(grid.width - 2, scope.center.x + scope.radius);
  const minY = trackHugging
    ? Math.max(1, Math.min(...anchors.map((a) => a.y)) - maxAnchorDist)
    : Math.max(1, scope.center.y - scope.radius);
  const maxY = trackHugging
    ? Math.min(grid.height - 2, Math.max(...anchors.map((a) => a.y)) + maxAnchorDist)
    : Math.min(grid.height - 2, scope.center.y + scope.radius);

  const candidates: Array<{ tile: TileSummary; dist: number }> = [];

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = grid.get(x, y);
      if (!t || !grid.isClearForBuilding(x, y, false)) continue;
      if (t.isParkEntrance) continue;
      if (isPathDeadEndAdjacent(grid, t)) continue;

      let best = Infinity;
      for (const a of anchors) {
        const d = manhattan(t, a);
        if (d < best) best = d;
      }
      if (best === 0 || best > maxAnchorDist) continue;
      candidates.push({ tile: t, dist: best });
    }
  }

  // Prefer tiles 1-4 tiles away from ride/entrance, well-distributed
  candidates.sort((a, b) => {
    const aIdeal = a.dist >= 1 && a.dist <= 3 ? 0 : a.dist;
    const bIdeal = b.dist >= 1 && b.dist <= 3 ? 0 : b.dist;
    return aIdeal - bIdeal || a.tile.y - b.tile.y || a.tile.x - b.tile.x;
  });

  const steps: BuildStep[] = [];
  const tiles: TileXY[] = [];

  for (const { tile } of candidates) {
    if (tiles.length >= maxItems) break;
    if (tiles.some((p) => manhattan(p, tile) < minSpacing)) continue;

    // Pick a scenery item compatible with tile slope
    const startIdx = (tile.x * 7 + tile.y * 13) % items.length;
    let chosen: LoadedObjectSummary | undefined;
    for (let k = 0; k < items.length; k++) {
      const cand = items[(startIdx + k) % items.length]!;
      const needsFlat = ((cand.flags ?? 0) & SmallSceneryFlag.REQUIRES_FLAT) !== 0;
      if (needsFlat && tile.slope !== 0) continue;
      chosen = cand;
      break;
    }
    if (!chosen) continue;

    const at = { x: tile.x, y: tile.y };
    const call: EngineActionCall = {
      action: "smallsceneryplace",
      args: {
        x: tileToWorld(tile.x),
        y: tileToWorld(tile.y),
        z: 0,
        direction: (tile.x + tile.y) & 3,
        quadrant: 0,
        object: chosen.index,
        primaryColour: 0,
        secondaryColour: 0,
        tertiaryColour: 0,
      },
    };
    steps.push(areaStep("scenery", at, call, tile.surfaceZ));
    tiles.push(at);
  }

  return {
    steps,
    followUpSteps: [],
    groupSize: 1,
    focus: { x: tileToWorld((tiles[0] ?? scope.center).x), y: tileToWorld((tiles[0] ?? scope.center).y) },
    tiles,
    label: scope.label,
    styleUsed,
    availableStyles,
    ...(tiles.length === 0 ? { missingReason: `No clear owned tiles suitable for scenery around ${scope.label}.` } : {}),
  };
}
