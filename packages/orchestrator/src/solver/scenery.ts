import {
  DIR_DELTAS,
  SmallSceneryFlag,
  manhattan,
  tileToWorld,
  type CameraFocusParams,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../director/presenter.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import { resolveAreaScope } from "./upkeep.ts";

export const DECORATE_TARGET_TYPES = ["ride", "zone", "entrance"] as const;
export type DecorateTargetType = (typeof DECORATE_TARGET_TYPES)[number];

export const DECORATE_DENSITIES = ["light", "medium", "lush"] as const;
export type DecorateDensity = (typeof DECORATE_DENSITIES)[number];

export interface DecoratePlan {
  calls: EngineActionCall[];
  focus: CameraFocusParams;
  tiles: TileXY[];
  targetLabel: string;
  styleUsed: string;
  availableStyles: string[];
  missingReason?: string;
}

const DENSITY_LIMITS: Record<DecorateDensity, { maxItems: number; minSpacing: number }> = {
  light: { maxItems: 10, minSpacing: 2 },
  medium: { maxItems: 20, minSpacing: 1 },
  lush: { maxItems: 32, minSpacing: 1 },
};

const KNOWN_THEME_KEYWORDS: ReadonlyArray<{ slug: string; pattern: RegExp }> = [
  { slug: "medieval", pattern: /medieval|castle|knight|tudor/i },
  { slug: "spooky", pattern: /spooky|creepy|horror|halloween|skeleton|grave/i },
  { slug: "pirate", pattern: /pirate|ship|buccaneer/i },
  { slug: "sci_fi", pattern: /sci[-_\s]?fi|space|martian|futur|robot/i },
  { slug: "egyptian", pattern: /egypt|pyramid|sphinx|pharaoh/i },
  { slug: "mine", pattern: /mine|wild west|western|mining/i },
  { slug: "jungle", pattern: /jungle|safari|tropic/i },
  { slug: "wonderland", pattern: /wonderland|candy|fairy|mushroom/i },
  { slug: "classical", pattern: /classic|roman|greek|statue/i },
  { slug: "abstract", pattern: /abstract|geom/i },
];

function isTreeOrShrub(obj: LoadedObjectSummary): boolean {
  return /tree|pine|oak|elm|birch|cedar|fir|cypress|palm|willow|shrub|bush|hedge|cactus/i.test(
    `${obj.name} ${obj.identifier}`,
  );
}

function isGardenOrFlower(obj: LoadedObjectSummary): boolean {
  const flags = obj.flags ?? 0;
  return (
    (flags & SmallSceneryFlag.CAN_WITHER) !== 0 ||
    /flower|garden|rose|tulip|shrub|hedge|topiary|urn/i.test(`${obj.name} ${obj.identifier}`)
  );
}

function isFountain(obj: LoadedObjectSummary): boolean {
  const flags = obj.flags ?? 0;
  return (
    (flags & (SmallSceneryFlag.IS_FOUNTAIN | SmallSceneryFlag.IS_CUPID_FOUNTAIN)) !== 0 ||
    /fountain|statue/i.test(`${obj.name} ${obj.identifier}`)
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

  const groupText = sceneryGroups.map((g) => `${g.name} ${g.identifier} ${g.legacyIdentifier ?? ""}`).join(" | ");
  for (const { slug, pattern } of KNOWN_THEME_KEYWORDS) {
    if (pattern.test(groupText)) {
      styles.add(slug);
    }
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

  const theme = KNOWN_THEME_KEYWORDS.find((k) => k.slug === normalized);
  if (theme) {
    const matchingGroups = sceneryGroups.filter((g) =>
      theme.pattern.test(`${g.name} ${g.identifier} ${g.legacyIdentifier ?? ""}`),
    );
    const groupIds = new Set(matchingGroups.flatMap((g) => g.items ?? []));
    const groupRefs = new Set(matchingGroups.map((g) => g.identifier));
    const themed = pool.filter(
      (o) =>
        groupIds.has(o.identifier) ||
        (o.sceneryGroups ?? []).some((sg) => groupRefs.has(sg)) ||
        theme.pattern.test(`${o.name} ${o.identifier}`),
    );
    if (themed.length > 0) return { items: themed, styleUsed: theme.slug };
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
  },
): DecoratePlan {
  const availableStyles = listAvailableSceneryStyles(smallScenery, sceneryGroups);
  const scope = resolveAreaScope(opts.targetType, opts.targetId, world, grid);
  if (!scope) {
    return {
      calls: [],
      focus: { x: tileToWorld(Math.floor(grid.width / 2)), y: tileToWorld(Math.floor(grid.height / 2)) },
      tiles: [],
      targetLabel: opts.targetType,
      styleUsed: opts.style,
      availableStyles,
      missingReason: `Target ${opts.targetType}${opts.targetId !== undefined ? ` #${opts.targetId}` : ""} was not found.`,
    };
  }

  if (smallScenery.length === 0) {
    return {
      calls: [],
      focus: { x: tileToWorld(scope.center.x), y: tileToWorld(scope.center.y) },
      tiles: [],
      targetLabel: scope.label,
      styleUsed: opts.style,
      availableStyles,
      missingReason: "No small scenery objects are loaded in this park.",
    };
  }

  const { items, styleUsed } = selectSceneryObjects(opts.style, smallScenery, sceneryGroups);
  const { maxItems, minSpacing } = DENSITY_LIMITS[opts.density];

  const anchors = scope.rideTiles.length > 0 ? scope.rideTiles : [scope.center];
  const candidates: Array<{ tile: TileSummary; dist: number }> = [];

  for (let y = Math.max(1, scope.center.y - scope.radius); y <= Math.min(grid.height - 2, scope.center.y + scope.radius); y++) {
    for (let x = Math.max(1, scope.center.x - scope.radius); x <= Math.min(grid.width - 2, scope.center.x + scope.radius); x++) {
      const t = grid.get(x, y);
      if (!t || !grid.isClearForBuilding(x, y, false)) continue;
      if (t.isParkEntrance) continue;
      if (isPathDeadEndAdjacent(grid, t)) continue;

      let best = Infinity;
      for (const a of anchors) {
        const d = manhattan(t, a);
        if (d < best) best = d;
      }
      if (best === 0 || best > scope.radius) continue;
      candidates.push({ tile: t, dist: best });
    }
  }

  // Prefer tiles 1-4 tiles away from ride/entrance, well-distributed
  candidates.sort((a, b) => {
    const aIdeal = a.dist >= 1 && a.dist <= 3 ? 0 : a.dist;
    const bIdeal = b.dist >= 1 && b.dist <= 3 ? 0 : b.dist;
    return aIdeal - bIdeal || a.tile.y - b.tile.y || a.tile.x - b.tile.x;
  });

  const calls: EngineActionCall[] = [];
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

    calls.push({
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
    });
    tiles.push({ x: tile.x, y: tile.y });
  }

  return {
    calls,
    focus: { x: tileToWorld((tiles[0] ?? scope.center).x), y: tileToWorld((tiles[0] ?? scope.center).y) },
    tiles,
    targetLabel: scope.label,
    styleUsed,
    availableStyles,
    ...(tiles.length === 0 ? { missingReason: `No clear owned tiles suitable for scenery around ${scope.label}.` } : {}),
  };
}
