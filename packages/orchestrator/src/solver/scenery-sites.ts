import { DIR_DELTAS, manhattan, tileKey, type LoadedObjectSummary, type TileSummary, type TileXY } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import type { AreaScope } from "./upkeep.ts";
import type { sceneryContext } from "./scenery-context.ts";
import { sceneryHeight, sceneryLevel, type SceneryLevel } from "./scenery-space.ts";
import type { ConcreteLayout, DecorateLayout, DecorationOptions } from "./scenery.ts";

function landscaped(t: TileSummary): boolean {
  return !!t.smallSceneryIndices?.length || t.hasScenery || !!t.hasSmallScenery ||
    !!t.spans?.some((s) => s.kind === "small_scenery" || s.kind === "large_scenery");
}

function protectedTile(t: TileSummary): boolean {
  return !!t.isParkEntrance || !!t.wallEdges || !!t.spans?.some((s) => s.kind === "wall" || s.kind === "banner");
}

export function blocksExpansion(grid: TileGrid, tile: TileSummary, planned: TileXY[], reserved: ReadonlySet<string>): boolean {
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

export function nearExisting(grid: TileGrid, tile: TileXY, spacing: number): boolean {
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

export interface Site {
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
export function* arrange(sites: Site[], layout: ConcreteLayout, center: TileXY, ride: boolean, placed: TileXY[], existingFocal?: TileXY) {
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

/** Count occupied quarters and gather legal sites before choosing new objects. */
export function surveyScenerySites(
  grid: TileGrid, scope: AreaScope, opts: DecorationOptions, context: ReturnType<typeof sceneryContext>,
  platformIds: Set<number>, pedestal: LoadedObjectSummary | undefined,
) {
  const placement = opts.placement ?? "auto";
  const mode = opts.mode ?? "add";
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

  const perTile = opts.density === "light" ? 1 : opts.density === "medium" ? 2 : 4;
  let area = 0, covered = 0;
  const existing: TileSummary[] = [];
  const layoutUsed: DecorateLayout = opts.layout && opts.layout !== "auto" ? opts.layout :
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

  return { area, covered, perTile, existing, candidates, layoutUsed };
}
