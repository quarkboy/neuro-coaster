import {
  DIR_DELTAS,
  SmallSceneryFlag,
  manhattan,
  tileToWorld,
  tileKey,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { constructionPart, sceneryRole, stackBase } from "./scenery-roles.ts";
import { featureCategory, planFeatures, availableFeatures, featureStyles } from "./features.ts";
import { planBorders, wallPalettes, wallStyles } from "./walls.ts";
import { isPlatform, sceneryHeight, sceneryLevel, sceneryPoses, type DecoratePlacement, type SceneryLevel } from "./scenery-space.ts";
import { resolveColorTheme, siteColorSeed, type ColorTheme } from "./color-themes.ts";
import { sceneryContext, spareBuildSite } from "./scenery-context.ts";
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

export const DECORATE_MODES = ["add", "restyle", "recolor", "remove"] as const;
export type DecorateMode = (typeof DECORATE_MODES)[number];

export const CREATIVITY = ["coordinated", "playful", "eccentric"] as const;
export interface CreativeOptions {
  creativity?: (typeof CREATIVITY)[number];
  objectId?: string;
  quantity?: number;
}
export const COMPOSITIONS = ["garden", "plaza", "promenade", "statue_garden", "gateway"] as const;
export const DECORATE_LAYOUTS = ["auto", "border", "clusters", "centerpiece", "grove", "flowerbed", "avenue", ...COMPOSITIONS] as const;
export type DecorateLayout = (typeof DECORATE_LAYOUTS)[number];
type ConcreteLayout = Exclude<DecorateLayout, "auto">;

export interface DecoratePlan extends AreaPlan {
  layoutUsed?: ConcreteLayout;
  styleUsed: string;
  availableStyles: string[];
}

const DENSITY_LIMITS: Record<DecorateDensity, { maxItems: number; minSpacing: number; coverage: number }> = {
  light: { maxItems: 10, minSpacing: 2, coverage: 0.3 },
  medium: { maxItems: 20, minSpacing: 1, coverage: 0.5 },
  lush: { maxItems: 32, minSpacing: 1, coverage: 0.75 },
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

/** One source of truth for both the action enum and the actual picks. */
function sceneryPalettes(scenery: readonly LoadedObjectSummary[], groups: readonly LoadedObjectSummary[]) {
  const palettes = new Map<string, LoadedObjectSummary[]>();
  const unlocked = scenery.filter(o => o.availableToBuild === true);
  const pool = unlocked.filter(o => !constructionPart(o));
  if (!unlocked.length) return palettes;
  // Stock groups often list their members only on the group side.
  const membersOf = (stems: ReadonlySet<string>) => {
    const ids = new Set(groups.filter(g => stems.has(identifierStem(g.identifier))).flatMap(g => g.items ?? []));
    return (obj: LoadedObjectSummary) => ids.has(obj.identifier) || inGroup(obj, stems);
  };
  const shrub = membersOf(TREE_GROUP_STEMS);

  const tree = (o: LoadedObjectSummary) => (isTreeOrShrub(o) || (shrub(o) && !isFountain(o))) &&
    sceneryRole(o) !== "statue" && sceneryRole(o) !== "fountain";
  const evergreen = pool.filter((o) => !hasFlag(o, SmallSceneryFlag.CAN_WITHER));
  const preferred = evergreen.filter((o) => tree(o) || isFountain(o));
  palettes.set("auto", preferred.length ? preferred : evergreen.length ? evergreen : pool);
  const add = (style: string, items: LoadedObjectSummary[]) => {
    if (items.length) palettes.set(style, items);
  };
  add("structures", unlocked.filter(constructionPart));
  add("statues", pool.filter(o => sceneryRole(o) === "statue"));
  add("trees", pool.filter(tree));
  add("gardens", pool.filter(o => isGardenOrFlower(o) || sceneryRole(o) === "flowers"));
  add("fountains", pool.filter(isFountain));
  for (const theme of THEME_RULES) {
    const matching = groups.filter((g) => classifyObject(g, THEME_RULES) === theme.kind);
    const members = new Set(matching.flatMap((g) => g.items ?? []));
    const refs = new Set(matching.map((g) => g.identifier));
    add(theme.kind, pool.filter((o) =>
      members.has(o.identifier) || o.sceneryGroups?.some((id) => refs.has(id)) || customNamed(o, theme.words),
    ));
  }
  return palettes;
}

export function listAvailableSceneryStyles(
  smallScenery: readonly LoadedObjectSummary[],
  sceneryGroups: readonly LoadedObjectSummary[],
  walls: readonly LoadedObjectSummary[] = [],
  features: readonly LoadedObjectSummary[] = [],
): string[] {
  return [...sceneryPalettes(smallScenery, sceneryGroups).keys(), ...wallPalettes(walls).keys(), ...availableFeatures(features, walls)];
}

/** Stable object identifiers survive research changes and duplicate display names. */
export function sceneryMenu(catalog: {
  smallScenery: LoadedObjectSummary[]; sceneryGroups: LoadedObjectSummary[];
  walls: LoadedObjectSummary[]; features: LoadedObjectSummary[];
}, filter?: string) {
  const palettes = sceneryPalettes(catalog.smallScenery, catalog.sceneryGroups);
  const walls = wallPalettes(catalog.walls);
  const rows: string[] = [];
  for (const o of [...catalog.smallScenery, ...catalog.walls, ...catalog.features]) {
    if (!o.availableToBuild || !o.identifier) continue;
    const small = o.type === "small_scenery";
    const feature = small ? undefined : featureCategory(o);
    const styles = feature ? [feature] : [...(small ? palettes : walls)]
      .filter(([k, group]) => k !== "auto" && group.includes(o)).map(([k]) => k);
    if (!small && !styles.length) continue;
    if (filter && filter !== "auto" && !styles.includes(filter)) continue;
    const role = small ? sceneryRole(o) : o.type;
    const info = [...new Set([role, ...styles])].join(", ");
    const price = o.price === undefined ? "" : " ~$" + (o.price / 10).toFixed(2);
    rows.push(o.name + " (" + info + ")" + price + " — " + o.identifier);
  }
  return rows.sort();
}

function landscaped(t: TileSummary): boolean {
  return !!t.smallSceneryIndices?.length || t.hasScenery || !!t.hasSmallScenery ||
    !!t.spans?.some((s) => s.kind === "small_scenery" || s.kind === "large_scenery");
}

function protectedTile(t: TileSummary): boolean {
  return !!t.isParkEntrance || !!t.wallEdges || !!t.spans?.some((s) => s.kind === "wall" || s.kind === "banner");
}

function blocksExpansion(grid: TileGrid, tile: TileSummary, planned: TileXY[], reserved: ReadonlySet<string>): boolean {
  for (const { dx, dy } of DIR_DELTAS) {
    const path = grid.get(tile.x + dx, tile.y + dy);
    if (!path?.hasPath || path.pathIsQueue) continue;
    const anotherExit = DIR_DELTAS.some((d) => {
      const p = grid.get(path.x + d.dx, path.y + d.dy);
      return p && (p.x !== tile.x || p.y !== tile.y) && grid.isClearForBuilding(p.x, p.y, false) &&
        !reserved.has(tileKey(p.x, p.y)) && !protectedTile(p) && !landscaped(p) && !grid.hasWallBetween(path.x, path.y, d.dir) &&
        !planned.some((q) => q.x === p.x && q.y === p.y);
    });
    if (!anotherExit) return true;
  }
  return false;
}

function nearExisting(grid: TileGrid, tile: TileXY, spacing: number): boolean {
  for (let dx = 1 - spacing; dx < spacing; dx++) {
    const radius = spacing - 1 - Math.abs(dx);
    for (let dy = -radius; dy <= radius; dy++) {
      if (dx === 0 && dy === 0) continue;
      const t = grid.get(tile.x + dx, tile.y + dy);
      if (t && landscaped(t)) return true;
    }
  }
  return false;
}

interface Site {
  level: SceneryLevel;
  count: number;
  tile: TileSummary;
  dist: number;
  pathDir?: number;
  anchorDir: number;
  priority: number;
  waterable: boolean;
}

function toward(from: TileXY, to: TileXY): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 2 : 0) : (dy > 0 ? 1 : 3);
}

/** Fill opposite sides of a ring before moving on to the next radius. */
function ringOrder(center: TileXY, a: Site, b: Site): number {
  const ax = a.tile.x - center.x, ay = a.tile.y - center.y;
  const bx = b.tile.x - center.x, by = b.tile.y - center.y;
  return ax * ax + ay * ay - bx * bx - by * by ||
    Math.abs(ax) - Math.abs(bx) || ax * ay - bx * by || ay - by || ax - bx;
}

/** A rejected site never becomes the centre of a composition. */
function* arrange(sites: Site[], layout: ConcreteLayout, center: TileXY, ride: boolean, placed: TileXY[], existingFocal?: TileXY) {
  sites.sort((a, b) => b.priority - a.priority || a.dist - b.dist || ringOrder(center, a, b));
  if (layout === "avenue") {
    // Work outward from the focal path. Try the opposite verge immediately
    // so a gateway frames both sides even under a tight budget.
    const edges = sites.filter(s => s.pathDir !== undefined);
    const lookup = new Map(edges.map(s => [tileKey(s.tile.x, s.tile.y), s]));
    const origin = existingFocal ?? center;
    edges.sort((a,b) => manhattan(origin, a.tile) - manhattan(origin, b.tile) || b.priority - a.priority);
    for (const site of edges) {
      yield { site, role: "row" } as const;
      const d = DIR_DELTAS[site.pathDir!]!;
      const opposite = lookup.get(tileKey(site.tile.x + d.dx * 2, site.tile.y + d.dy * 2));
      if (opposite) yield { site: opposite, role: "row" } as const;
    }
    return;
  }
  if (layout === "flowerbed") {
    // Grow contiguous beds parallel to paths where staff can reach them.
    const edges = sites.filter(s => s.pathDir !== undefined && s.waterable);
    const lookup = new Map(edges.map(s => [tileKey(s.tile.x, s.tile.y), s]));
    for (const site of edges) {
      const d = DIR_DELTAS[(site.pathDir! + 1) % 4]!;
      yield { site, role: "low" } as const;
      for (const offset of [1, -1, 2, -2]) {
        const next = lookup.get(tileKey(site.tile.x + d.dx * offset, site.tile.y + d.dy * offset));
        if (next && next.pathDir === site.pathDir) yield { site: next, role: "low" } as const;
      }
    }
    return;
  }
  if (layout === "border") {
    // Establish an evenly spaced row along each edge, then fill gaps at higher densities.
    const phase = (s: Site) => {
      const dir = ride ? s.anchorDir : s.pathDir ?? s.anchorDir;
      const along = dir % 2 ? s.tile.x : s.tile.y;
      return (along % 2) * 2 + Math.floor(along / 2) % 2;
    };
    const edge = sites.filter(s => ride ? s.dist <= 1 : s.pathDir !== undefined || s.tile.hasPath);
    edge.sort((a, b) => b.priority - a.priority || phase(a) - phase(b));
    for (const site of edge) yield { site, role: "row" } as const;
    return;
  }

  if (layout === "centerpiece") {
    // Prefer a focal point visible from a path and close to the requested centre.
    const score = (s: Site) => manhattan(center, s.tile) + (s.pathDir === undefined ? 3 : 0);
    sites.sort((a, b) => b.priority - a.priority || score(a) - score(b));
    if (!existingFocal) {
      for (const site of sites) {
        yield { site, role: "feature" } as const;
        if (placed.length) break;
      }
    }
    const focal = existingFocal ?? placed[0];
    if (!focal) return;
    sites.sort((a, b) => ringOrder(focal, a, b));
    for (const site of sites) {
      const role = manhattan(focal, site.tile) <= 2 || site.pathDir !== undefined ? "low" : "tall";
      yield { site, role } as const;
    }
    return;
  }

  // Each grove gets a taller anchor and a skirt of up to four smaller neighbours.
  // Start the next grove at least five tiles away while there is room.
  const nearby = new Map(sites.map(s => [tileKey(s.tile.x, s.tile.y), s]));
  const seeds: TileXY[] = [];
  for (const separation of (layout === "grove" ? [7, 4, 1] : [5, 3, 1])) {
    for (const site of sites) {
      const t = site.tile;
      if (seeds.some(p => manhattan(p, t) < separation)) continue;
      const before = placed.length;
      yield { site, role: "tall" } as const;
      if (placed.length === before) continue;
      seeds.push(t);
      const neighbours: Site[] = [];
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const neighbour = nearby.get(tileKey(t.x + dx, t.y + dy));
          if (neighbour && neighbour !== site && dx * dx + dy * dy <= 5) neighbours.push(neighbour);
        }
      }
      neighbours.sort((a, b) => ringOrder(t, a, b));
      for (const neighbour of neighbours) {
        if (placed.length - before >= (layout === "grove" ? 9 : 5)) break;
        const canopy = layout === "grove" && manhattan(t, neighbour.tile) === 1;
        yield { site: neighbour, role: canopy ? "tall" : "low" } as const;
      }
    }
  }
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
  opts: CreativeOptions & {
    walls?: readonly LoadedObjectSummary[];
    features?: readonly LoadedObjectSummary[];
    /** Remaining allowance and focal point for a layer of a mixed layout. */
    itemLimit?: number;
    focalPoint?: TileXY;
    signText?: string;
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    layout?: DecorateLayout;
    placement?: DecoratePlacement;
    mode?: DecorateMode;
    colorTheme?: ColorTheme;
    context?: ReturnType<typeof sceneryContext>;
    rideTrackTiles?: readonly TileXY[];
    /** Rejected proposals reserve neither space nor coverage. */
    accept?: (call: EngineActionCall, base?: EngineActionCall) => boolean;
  },
): DecoratePlan {
  const palettes = sceneryPalettes(smallScenery, sceneryGroups);
  const availableStyles = [...palettes.keys(), ...wallPalettes(opts.walls ?? []).keys(), ...availableFeatures(opts.features ?? [], opts.walls ?? [])];
  const scope = resolveAreaScope(opts.targetType, opts.targetId, world, grid, opts.rideTrackTiles);
  if (!scope) {
    return {
      ...emptyAreaPlan(opts.targetType, mapCentre(grid), targetNotFound(opts.targetType, opts.targetId)),
      styleUsed: opts.style,
      availableStyles,
    };
  }

  let styleUsed = opts.style.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const mode = opts.mode ?? "add";
  const context = opts.context ?? sceneryContext(grid, world);
  const ride = opts.targetType === "ride" ? world.rides.find(r => r.id === opts.targetId) : undefined;
  const fail = (reason: string): DecoratePlan => ({
    ...emptyAreaPlan(scope.label, scopeCentre(scope), reason), styleUsed, availableStyles,
  });
  const copies = opts.quantity ?? (opts.objectId ? 1 : Infinity);
  const maxItems = Math.min(opts.itemLimit ?? Infinity, copies * (opts.placement === "stacked" ? 2 : 1),
    DENSITY_LIMITS[opts.density].maxItems);
  const mixed = COMPOSITIONS.find(k => k === opts.layout);
  if (mode !== "add" && (opts.objectId || opts.quantity !== undefined || opts.creativity)) {
    return fail("Object, quantity and creativity apply only to new decorations.");
  }
  if (opts.quantity !== undefined && (!opts.objectId || !Number.isInteger(copies) || copies < 1 || copies > 32)) {
    return fail("Choose an object_id and 1 to 32 copies.");
  }
  const exact = opts.objectId ? [...smallScenery, ...opts.walls ?? [], ...opts.features ?? []]
    .find(o => o.identifier === opts.objectId && o.availableToBuild === true) : undefined;
  if (opts.objectId) {
    if (!exact) return fail("Object unavailable. Inspect scenery for current object IDs.");
    if (mixed) return fail("Use a single-category layout with object_id.");
    if (exact.type === "small_scenery") {
      styleUsed = [...palettes].find(([style, group]) => style !== "auto" && group.includes(exact))?.[0] ?? "auto";
    } else {
      const kind = featureCategory(exact) ?? [...wallPalettes([exact]).keys()][0];
      if (!kind) return fail("Unsupported scenery object.");
      styleUsed = kind;
    }
    if (opts.signText && !exact.isSign && exact.type !== "banner") return fail("Choose a sign or banner for lettering.");
  }
  if (mixed) {
    const layout = mixed;
    const combined: DecoratePlan = { ...emptyAreaPlan(scope.label, scopeCentre(scope), "No room for this composition."),
      styleUsed, layoutUsed: layout, availableStyles };
    if (mode !== "add" || (opts.placement && !["auto", "ground"].includes(opts.placement))) {
      combined.missingReason = "Mixed layouts use add with automatic or ground placement.";
      return combined;
    }
    if (!availableStyles.includes(styleUsed)) {
      combined.missingReason = "This scenery style is unavailable.";
      return combined;
    }
    // Plan the focal object first. Every layer uses the same quote ledger and
    // reserves its entire footprint before the next layer starts.
    const keepClear = new Set(context.keepClear);
    let focalPoint: TileXY | undefined;
    const layer = (style: string, shape: DecorateLayout, count: number, objects = opts.features) => {
      const itemLimit = Math.min(count, maxItems - combined.steps.length);
      if (itemLimit <= 0 || !availableStyles.includes(style)) return false;
      const part = planDecorateArea(grid, smallScenery, sceneryGroups, world, {
        ...opts, style, layout: shape, features: objects, itemLimit, focalPoint, context: { ...context, keepClear },
      });
      if (!part.steps.length) return false;
      if (!combined.steps.length) {
        combined.focus = part.focus;
        focalPoint = part.tiles[0];
        delete combined.missingReason;
      }
      combined.steps.push(...part.steps);
      combined.tiles.push(...part.tiles);
      for (const t of part.tiles) keepClear.add(tileKey(t.x, t.y));
      return true;
    };
    const choose = (...styles: string[]) => styles.find(s => availableStyles.includes(s)) ?? "auto";
    const planting = styleUsed !== "auto" && palettes.has(styleUsed) ? styleUsed :
      (layout === "garden" || layout === "statue_garden") ? choose("gardens", "trees") : choose("trees", "auto");
    const border = wallStyles.some(s => s === styleUsed) ? styleUsed :
      (layout === "garden" || layout === "statue_garden") ? choose("hedges", "fences", "walls") : choose("fences", "walls", "hedges");
    const main = ["landmarks", "buildings"].includes(styleUsed) ? styleUsed : choose("landmarks", "buildings");
    if (layout === "statue_garden") {
      if (!layer("statues", "centerpiece", 1)) return fail("No suitable statue site or unlocked statue within budget.");
    } else if (layout === "plaza" || ["landmarks", "buildings"].includes(styleUsed)) {
      const groups = sceneryGroups.filter(g => classifyObject(g, THEME_RULES) === styleUsed);
      const members = new Set(groups.flatMap(g => g.items ?? []));
      const matching = opts.features?.filter(o => members.has(o.identifier) ||
        o.sceneryGroups?.some(g => groups.some(group => group.identifier === g)));
      if (groups.length && main !== "auto") {
        if (!layer(main, "centerpiece", 1, matching) && main !== "buildings") layer("buildings", "centerpiece", 1, matching);
      } else if (main !== "auto") layer(main, "centerpiece", 1);
    } else if (layout === "garden" && planting !== "fountains") {
      layer("fountains", "centerpiece", 1);
    }
    if (opts.signText || layout === "gateway" || layout === "promenade" || ["signs", "banners"].includes(styleUsed)) {
      const first = styleUsed === "signs" || styleUsed === "banners" ? styleUsed :
        layout === "promenade" || layout === "gateway" ? "banners" : "signs";
      if (!layer(first, "centerpiece", 1) && !layer(first === "banners" ? "signs" : "banners", "auto", 1)
          && layout === "gateway") return fail("No suitable gateway sign or banner.");
    }
    if (border !== "auto") layer(border, "border", Math.floor(maxItems * (layout === "promenade" ? 0.5 : 0.3)));
    const alongPath = layout === "promenade" || layout === "gateway";
    if (!layer(planting, alongPath ? "avenue" : "centerpiece", maxItems)) {
      if (alongPath) layer(planting, "clusters", maxItems);
      else if (styleUsed === "auto" && planting === "gardens") layer("trees", "centerpiece", maxItems);
    }
    return combined;
  }
  const theme = opts.colorTheme ? resolveColorTheme(opts.colorTheme, siteColorSeed(scope.center)) : undefined;
  const colours = {
    primaryColour: theme?.trackMain ?? ride?.colourScheme?.main ?? 0,
    secondaryColour: theme?.trackAdditional ?? ride?.colourScheme?.additional ?? 0,
    tertiaryColour: theme?.trackSupports ?? ride?.colourScheme?.supports ?? 0,
  };
  const features = (limit: number) => planFeatures(grid, scope, opts, styleUsed, availableStyles, context, colours, limit);
  if (featureStyles.some(s => s === styleUsed)) return features(maxItems);
  const borders = (maxItems: number) => planBorders(grid, scope, opts, styleUsed, availableStyles, context, colours,
    { ...DENSITY_LIMITS[opts.density], maxItems });
  if (wallStyles.some(style => style === styleUsed)) return borders(maxItems);
  const template = opts.layout;
  const palette = styleUsed === "auto" && !exact ?
    (template === "grove" ? "trees" : template === "flowerbed" ? "gardens" : "auto") : styleUsed;
  let items = exact ? [exact] : palettes.get(palette);
  if (items && template === "flowerbed" && !exact) items = items.filter(o => sceneryRole(o) === "flowers");
  if (items && !items.length && (mode === "add" || mode === "restyle")) return fail("No matching objects for this layout and style.");
  if (!items) {
    const reason = availableStyles.length ? `Scenery style "${palette}" is unavailable.` : "No verified buildable small scenery.";
    return { ...emptyAreaPlan(scope.label, scopeCentre(scope), reason), styleUsed, availableStyles };
  }
  const { coverage } = DENSITY_LIMITS[opts.density];
  const minSpacing = template === "flowerbed" || template === "grove" ? 1 : DENSITY_LIMITS[opts.density].minSpacing;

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

  const placement = opts.placement ?? "auto";
  if (!exact && placement === "water" && palette === "auto") {
    const waterPlants = smallScenery.filter(o => o.availableToBuild && sceneryRole(o) === "aquatic");
    if (waterPlants.length) items = waterPlants;
  }
  const platforms = smallScenery.filter(isPlatform);
  const platformIds = new Set(platforms.map(o => o.index));
  const pedestal = stackBase(platforms);
  if (placement === "stacked" && !pedestal) {
    return { ...emptyAreaPlan(scope.label, scopeCentre(scope), "No unlocked support block for a stack."), styleUsed, availableStyles };
  }
  const perTile = opts.density === "light" ? 1 : opts.density === "medium" ? 2 : 4;
  let area = 0, covered = 0;
  const tintable = (o: LoadedObjectSummary) => hasFlag(o, SmallSceneryFlag.PRIMARY | SmallSceneryFlag.SECONDARY | SmallSceneryFlag.TERTIARY);
  if (!exact && theme && palette === "auto" && placement !== "water") {
    const flowers = palettes.get("gardens")?.filter(tintable) ?? [];
    items = [...new Set([...items, ...flowers])];
  }
  const suitable = (o: LoadedObjectSummary, waterable: boolean) =>
    (!!exact || placement === "water" || sceneryRole(o) !== "aquatic") &&
    (!hasFlag(o, SmallSceneryFlag.CAN_WITHER) || (hasFlag(o, SmallSceneryFlag.CAN_BE_WATERED) && waterable));
  const existing: TileSummary[] = [];
  const layoutUsed = opts.layout && opts.layout !== "auto" ? opts.layout :
    placement === "water" || placement === "above" || placement === "under" ? "clusters" :
    opts.targetType === "entrance" ? "centerpiece" : trackHugging ? "border" : "clusters";
  const candidates: Site[] = [];

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = grid.get(x, y);
      if (!t || !t.owned || t.hasEntrance || protectedTile(t)) continue;

      let best = Infinity;
      let nearest = scope.center;
      for (const a of anchors) {
        const d = manhattan(t, a);
        if (d < best) {
          best = d;
          nearest = a;
        }
      }
      if ((best === 0 && opts.targetType !== "zone" && !t.hasTrack) || best > maxAnchorDist) continue;
      const occupied = landscaped(t);
      if (occupied) existing.push(t);
      if (mode !== "add") continue;
      const level = sceneryLevel(t, placement, platformIds);
      if (!level) {
        if (placement === "stacked" && occupied && !t.hasTrack && !t.hasPath) { area++; covered++; }
        continue;
      }
      area++;
      const props = t.spans?.filter(s => s.kind === "small_scenery" || s.kind === "large_scenery") ?? [];
      // Old map snapshots without geometry must never be treated as free.
      if (occupied && !props.length) { covered++; continue; }
      const layer = props.filter(s => s.clearanceZ > (level.z || t.surfaceZ) &&
        (!level.z || s.baseZ <= level.z));
      const mask = layer.reduce((bits, s) => bits | (s.mask ?? 15), 0);
      const units = [1, 2, 4, 8].filter(bit => bit & mask).length;
      const used = Math.max(units / 4, layer.length / perTile);
      covered += Math.min(1, used);
      if (used >= 1) continue;
      if (placement === "stacked") level.z = t.surfaceZ + sceneryHeight(pedestal!);
      const insight = context.inspect(t);
      const path = DIR_DELTAS.find(d => grid.get(x + d.dx, y + d.dy)?.hasPath && !grid.hasWallBetween(x, y, d.dir));
      candidates.push({
        tile: t, level, count: layer.length, dist: best, pathDir: path?.dir, anchorDir: insight.pathDir ?? toward(t, nearest),
        priority: (opts.targetType === "ride" && best === 0 && (placement === "under" || placement === "above") ? 200 : 0) +
          insight.visible, waterable: insight.waterable,
      });
    }
  }

  const steps: BuildStep[] = [];
  const tiles: TileXY[] = [];

  if (mode !== "add") {
    // Remove top-down. Never replace across another quarter or deck.
    existing.sort((a, b) => manhattan(a, scope.center) - manhattan(b, scope.center));
    const edits = existing.flatMap(t => (t.decorations ?? (t.decoration ? [t.decoration] : []))
      .map(old => ({ t, old })).sort((a, b) => b.old.z - a.old.z));
    for (const { t, old } of edits) {
      if (steps.length >= maxItems) break;
      if (context.keepClear.has(tileKey(t.x, t.y))) continue;
      const obj = smallScenery.find(o => o.index === old.object);
      if (!obj) continue;
      const matches = styleUsed === "auto" || items.includes(obj);
      const loc = { x: tileToWorld(t.x), y: tileToWorld(t.y), z: old.z, quadrant: old.quadrant };
      let call: EngineActionCall;
      if (mode === "remove" && matches) {
        // A support can only be removed after every object resting on it.
        if (hasFlag(obj, SmallSceneryFlag.SUPPORTS_ABOVE)) {
          const top = old.z + sceneryHeight(obj);
          const resting = t.spans?.filter(s => s.baseZ === top).length ?? 0;
          const lifting = steps.filter(step => step.tile?.x === t.x && step.tile.y === t.y && step.call.args.z === top).length;
          if (resting > lifting) continue;
        }
        call = { action: "smallsceneryremove", args: { ...loc, object: old.object } };
      } else if (mode === "restyle" && !items.includes(obj)) {
        const { waterable } = context.inspect(t);
        // OpenRCT2's trackDesign flag allows an overlapping replacement with
        // clearance and removal cost checked together. Require a full tile
        // on level ground so the new object cannot miss the old one.
        if (t.slope !== 0 || old.z !== t.surfaceZ || (t.spans?.length ?? 0) > 1) continue;
        const replacements = items.filter(o => hasFlag(o, SmallSceneryFlag.FULL_TILE) && !hasFlag(o, SmallSceneryFlag.DIAGONAL | SmallSceneryFlag.HALF_TILE) && suitable(o, waterable));
        const next = (theme && replacements.find(tintable)) || replacements[0];
        if (!next) continue;
        call = { action: "smallsceneryplace", args: {
          ...loc, z: 0, object: next.index, direction: old.direction, flags: 1 << 7, ...colours,
        } };
      } else {
        if (!matches || !theme || !tintable(obj)) continue;
        const primaryColour = hasFlag(obj, SmallSceneryFlag.PRIMARY) ? colours.primaryColour : old.primaryColour;
        const secondaryColour = hasFlag(obj, SmallSceneryFlag.SECONDARY) ? colours.secondaryColour : old.secondaryColour;
        const tertiaryColour = hasFlag(obj, SmallSceneryFlag.TERTIARY) ? colours.tertiaryColour : old.tertiaryColour;
        if (primaryColour === old.primaryColour && secondaryColour === old.secondaryColour && tertiaryColour === old.tertiaryColour) continue;
        call = { action: "smallscenerysetcolour", args: {
          ...loc, sceneryType: old.object, primaryColour, secondaryColour, tertiaryColour,
        } };
      }
      call.expectedDecoration = old;
      if (opts.accept && !opts.accept(call)) continue;
      const at = { x: t.x, y: t.y };
      steps.push(areaStep("scenery", at, call, old.z));
      tiles.push(at);
    }
    if (styleUsed === "auto" && mode !== "restyle" && opts.walls?.length && steps.length < maxItems) {
      const border = borders(maxItems - steps.length);
      steps.push(...border.steps);
      tiles.push(...border.tiles);
    }
    if (styleUsed === "auto" && mode !== "restyle" && opts.features?.length && steps.length < maxItems) {
      const extra = features(maxItems - steps.length);
      steps.push(...extra.steps);
      tiles.push(...extra.tiles);
    }
    const focus = tiles[0] ?? scope.center;
    return {
      steps, tiles, followUpSteps: [], groupSize: 1, label: scope.label, styleUsed, availableStyles,
      focus: { x: tileToWorld(focus.x), y: tileToWorld(focus.y) },
      ...(!steps.length ? { missingReason: mode === "recolor"
        ? "No matching decorations of yours need that palette or support recoloring."
        : `No eligible decorations of yours to ${mode} around ${scope.label}.` } : {}),
    };
  }

  // Existing and proposed decorations share one area target, even across jobs.
  const keepClear = opts.targetType === "zone"
    ? spareBuildSite(grid, candidates.map(s => s.tile).filter(t => grid.isClearForBuilding(t.x, t.y, false)), context.keepClear) : context.keepClear;
  let remaining = Math.ceil(area * coverage) - covered;
  const byPrice = (a: LoadedObjectSummary, b: LoadedObjectSummary) => (a.price ?? 0) - (b.price ?? 0);
  const cheapestFirst = [...items].sort(byPrice);
  // Repeat a small set of silhouettes. Reserve fountains for the focal point
  // when auto has ordinary planting available.
  const plants = items.filter(o => !isFountain(o));
  const body = (styleUsed === "auto" && plants.length ? plants : items)
    .slice().sort((a, b) => (a.height ?? 0) - (b.height ?? 0) || a.index - b.index);
  const feature = items.find(isFountain) ?? body[body.length - 1]!;
  const low = body[Math.floor(body.length / 5)]!;
  const tall = body[Math.floor(body.length * 0.8)]!;
  const bodyByPrice = [...body].sort(byPrice);
  const focalIds = new Set(items.filter(o => o === feature || isFountain(o)).map(o => o.index));
  const existingFocal = layoutUsed === "centerpiece" ? existing
    .filter(t => t.smallSceneryIndices?.some(i => focalIds.has(i)))
    .sort((a, b) => manhattan(a, scope.center) - manhattan(b, scope.center))[0] : undefined;
  const creativity = opts.creativity ?? "coordinated";
  // Use accepted sites, never the number of queries, to choose accents.
  // Replanning after a rejected quote must reproduce the same objects.
  const seed = scope.center.x * 31 + scope.center.y;
  const accents = creativity === "eccentric" && !exact && template !== "flowerbed" && styleUsed !== "structures" && placement !== "water"
    ? [...(palettes.get("statues") ?? []), ...(palettes.get("fountains") ?? [])].filter(o => !items.includes(o)) : [];
  const varieties = [...new Map(body.map(o => [o.name, o])).values()];
  const attempted = new Set<Site>();
  for (const { site, role } of arrange(candidates, layoutUsed, scope.center, opts.targetType === "ride", tiles, opts.focalPoint ?? existingFocal)) {
    if (steps.length >= maxItems || remaining <= 0) break;
    if (attempted.has(site)) continue;
    attempted.add(site);
    const { tile } = site;
    if (tiles.some((p) => manhattan(p, tile) < minSpacing) || nearExisting(grid, tile, minSpacing)) continue;
    if (keepClear.has(tileKey(tile.x, tile.y))) continue;
    if (!tile.hasPath && !tile.hasTrack && blocksExpansion(grid, tile, tiles, keepClear)) continue;

    const { level } = site;
    const facing = site.pathDir ?? site.anchorDir;
    const at = { x: tile.x, y: tile.y };
    const xy = { x: tileToWorld(tile.x), y: tileToWorld(tile.y) };
    const base: EngineActionCall | undefined = placement === "stacked" ? {
      action: "smallsceneryplace", exactScenery: true,
      args: { ...xy, z: 0, object: pedestal!.index, direction: facing, quadrant: 0, ...colours },
    } : undefined;
    const occupied = [...(tile.spans ?? [])];
    const fits = (o: LoadedObjectSummary) => suitable(o, site.waterable) &&
      !(hasFlag(o, SmallSceneryFlag.CAN_WITHER) && (level.z || tile.waterHeight)) &&
      !(!exact && level.z && isPlatform(o) && constructionPart(o));
    const preferred = role === "feature" ? feature : role === "low" ? low : tall;
    const pool = role === "feature" ? cheapestFirst : bodyByPrice;
    const tint = theme && role !== "feature" && !tintable(preferred) && pool.find(o => tintable(o) && fits(o));
    const ordinal = tiles.length;
    let pick = tint || preferred;
    if (role !== "feature" && !exact) {
      if (creativity === "playful") {
        pick = body[(seed + ordinal * (body.length - 1)) % body.length]!;
      } else if (creativity === "eccentric") {
        const motif = body[(seed + Math.floor(ordinal / 8)) % body.length]!;
        const accent = accents.length ? accents[(seed + ordinal) % accents.length]! : body[(body.indexOf(motif) + 1) % body.length]!;
        pick = ordinal % 4 === 3 ? accent : motif;
      } else if (varieties.length > 1 && ordinal % 3 === 2) {
        // Keep a consistent silhouette but break up long identical runs.
        const alternatives = varieties.filter(o => o.name !== pick.name).sort((a,b) =>
          Math.abs((a.height ?? 0) - (pick.height ?? 0)) - Math.abs((b.height ?? 0) - (pick.height ?? 0)));
        pick = alternatives[0]!;
      }
    }
    const choices = [...new Set([pick, tint || preferred, ...pool])].filter(fits);
    const paint = creativity === "eccentric" && ordinal % 4 === 3 && !opts.colorTheme && tintable(pick)
      ? resolveColorTheme("neon", siteColorSeed(at)) : undefined;
    const siteColours = paint ? { primaryColour: paint.trackMain, secondaryColour: paint.trackAdditional,
      tertiaryColour: paint.trackSupports } : colours;
    if (!choices.length) continue;
    let count = site.count;
    // Reserve every planned volume immediately. Engine queries see only the pre-job map.
    while (count < perTile && steps.length < maxItems && remaining > 0) {
      let accepted = false;
      let tried = 0;
      const start = (count - site.count) % Math.min(choices.length, 3);
      for (let i = 0; i < choices.length; i++) {
        const obj = choices[(start + i) % choices.length]!;
        const poses = sceneryPoses(tile, obj, level, facing, occupied);
        for (const { volume, quadrant, direction } of poses) {
          if (++tried > 8) break;
          const call: EngineActionCall = {
            action: "smallsceneryplace",
            exactScenery: !!(level.z || tile.spans?.length || volume.mask !== 15 || tile.waterHeight || hasFlag(obj, SmallSceneryFlag.ROTATABLE)),
            args: { ...xy, z: level.z, direction, quadrant, object: obj.index,
              ...(tintable(obj) ? siteColours : { primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 }) },
          };
          if (opts.accept && !opts.accept(call, base)) continue;
          if (base) steps.push(areaStep("scenery", at, base, tile.surfaceZ));
          steps.push(areaStep("scenery", at, call, volume.baseZ));
          if (count === site.count) tiles.push(at);
          occupied.push(volume);
          count++;
          const fraction = [1, 2, 4, 8].filter(bit => bit & volume.mask!).length / 4;
          const single = base || !obj.height || hasFlag(obj, SmallSceneryFlag.IS_TREE) || role === "feature";
          remaining -= single ? 1 : Math.max(1 / perTile, fraction);
          if (single) count = perTile;
          accepted = true;
          break;
        }
        if (accepted || tried > 8) break;
      }
      if (!accepted) break;
    }
  }

  const missingReason = !area ? `No eligible sites for ${placement} placement around ${scope.label}.` : remaining <= 0
    ? `${scope.label} already meets ${opts.density} scenery density.`
    : items.every(o => hasFlag(o, SmallSceneryFlag.CAN_WITHER)) && !candidates.some(s => s.waterable)
      ? "Gardens need an adjacent reachable path with a handyman assigned to water flowers."
    : layoutUsed === "flowerbed" ? "A flowerbed needs a path with a handyman assigned to water nearby flowers."
    : layoutUsed === "border"
      ? `No room for a border along the ${opts.targetType === "ride" ? "ride" : "paths"} at ${scope.label}. Try clusters.`
      : `No suitable clear tiles at ${opts.density} spacing around ${scope.label}.`;
  return {
    steps,
    followUpSteps: [],
    groupSize: placement === "stacked" ? 2 : 1,
    focus: { x: tileToWorld((tiles[0] ?? scope.center).x), y: tileToWorld((tiles[0] ?? scope.center).y) },
    tiles,
    label: scope.label,
    styleUsed,
    layoutUsed,
    availableStyles,
    ...(tiles.length === 0 ? { missingReason } : {}),
  };
}
