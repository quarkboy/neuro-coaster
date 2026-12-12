import { DIR_DELTAS, manhattan, tileKey, tileToWorld, type EngineActionCall, type LoadedObjectSummary,
  type TileSummary, type TileXY } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep, emptyAreaPlan } from "./area-plan.ts";
import type { AreaScope } from "./upkeep.ts";
import type { DecoratePlan, planDecorateArea } from "./scenery.ts";
import { spareBuildSite, type sceneryContext } from "./scenery-context.ts";

// WallSceneryFlag uses different bits from small scenery.
const PRIMARY = 1, FLAT = 4, DOOR = 16, SECONDARY = 64, TERTIARY = 128;
export const wallPaint = PRIMARY | SECONDARY | TERTIARY;
export const wallStyles = ["fences", "hedges", "walls"] as const;

function kind(o: LoadedObjectSummary) {
  if (!o.height || o.flags === undefined || o.isSign !== false || (o.flags & DOOR)) return;
  const stem = o.identifier.split(".").pop() ?? "";
  // Gate variants have an opening in the artwork and still block movement.
  if (/^(wchg|whgg|wpfg|wmfg|wswg|wfwg|wbrg)$/.test(stem) || /\bgates?\b/i.test(o.name)) return;
  if (/^(wch|whg)$/.test(stem) || /\bhedges?\b/i.test(o.name)) return "hedges";
  if (/^(wpf|wmf|wfw1|wpw3|wjf|wbw|wsw[12]?|wallmm1[67]|wwtwa?|wmww)$/.test(stem) ||
    /\b(fences?|railings?)\b/i.test(o.name)) return "fences";
  if (/\b(arch|window|waterfall|door|doorway|post|poles?)\b/i.test(o.name) && !/post wall/i.test(o.name)) return;
  if (/^(wbr|wc\d|wall[a-z]{2}\d)/.test(stem) || /\bwalls?\b/i.test(o.name)) return "walls";
}

export function wallPalettes(objects: readonly LoadedObjectSummary[]) {
  const result = new Map<string, LoadedObjectSummary[]>();
  for (const style of wallStyles) {
    const pool = objects.filter(o => o.availableToBuild === true && kind(o) === style);
    if (pool.length) result.set(style, pool);
  }
  return result;
}

interface Edge {
  tile: TileSummary;
  dir: number;
  score: number;
  line: number;
  along: number;
  path?: TileSummary;
}

type Options = Parameters<typeof planDecorateArea>[4];
type Colours = { primaryColour: number; secondaryColour: number; tertiaryColour: number };

export function planBorders(grid: TileGrid, scope: AreaScope, opts: Options, style: string,
  availableStyles: string[], context: ReturnType<typeof sceneryContext>, colours: Colours,
  limits: { coverage: number; maxItems: number }): DecoratePlan {
  const objects = opts.walls ?? [];
  const pool = (wallPalettes(objects).get(style) ?? []).filter(o => !opts.objectId || o.identifier === opts.objectId);
  const result: DecoratePlan = { ...emptyAreaPlan(scope.label, { x: tileToWorld(scope.center.x),
    y: tileToWorld(scope.center.y) }, "No safe border edges here."), styleUsed: style, availableStyles };
  const fail = (reason: string) => ({ ...result, missingReason: reason });
  const mode = opts.mode ?? "add";
  if (mode === "restyle") return fail("Use recolor, or remove the old border before adding a new style.");
  if (mode === "add" && ((opts.layout && !["auto", "border"].includes(opts.layout)) ||
    (opts.placement && !["auto", "ground"].includes(opts.placement)))) {
    return fail("Walls, hedges and fences use ground placement and border layout.");
  }
  const anchors = scope.rideTiles.length ? scope.rideTiles : [scope.center];
  const radius = scope.rideTiles.length > 1 ? 4 : scope.radius;
  const area = new Map<string, TileSummary>();
  for (const a of anchors) for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius + Math.abs(dx); dy <= radius - Math.abs(dx); dy++) {
      const t = grid.get(a.x + dx, a.y + dy);
      if (t?.owned) area.set(tileKey(t.x, t.y), t);
    }
  }
  const tiles = [...area.values()].sort((a, b) => manhattan(a, scope.center) - manhattan(b, scope.center));
  const add = (t: TileSummary, call: EngineActionCall, z: number) => {
    if (opts.accept && !opts.accept(call)) return false;
    const at = { x: t.x, y: t.y };
    if (!result.steps.length) {
      result.focus = { x: tileToWorld(t.x), y: tileToWorld(t.y) };
      delete result.missingReason;
    }
    result.tiles.push(at);
    result.steps.push(areaStep("scenery", at, call, z));
    return true;
  };
  const reserved = (t: TileXY) => context.keepClear.has(tileKey(t.x, t.y));
  if (mode !== "add") {
    result.missingReason = "No matching editable border segments here.";
    for (const t of tiles) for (const old of t.walls ?? []) {
      if (!old.owned || reserved(t)) continue;
      const obj = objects.find(o => o.index === old.object);
      if (!obj || obj.isSign || (style !== "auto" && kind(obj) !== style)) continue;
      const loc = { x: tileToWorld(t.x), y: tileToWorld(t.y), z: old.z, direction: old.direction };
      if (mode === "remove") add(t, { action: "wallremove", args: loc, expectedWall: old }, old.z);
      else {
        const flags = obj.flags ?? 0;
        const primaryColour = flags & PRIMARY ? colours.primaryColour : old.primaryColour;
        const secondaryColour = flags & SECONDARY ? colours.secondaryColour : old.secondaryColour;
        const tertiaryColour = flags & TERTIARY ? colours.tertiaryColour : old.tertiaryColour;
        if (!opts.colorTheme || (primaryColour === old.primaryColour && secondaryColour === old.secondaryColour &&
          tertiaryColour === old.tertiaryColour)) continue;
        add(t, { action: "wallsetcolour", expectedWall: old,
          args: { ...loc, primaryColour, secondaryColour, tertiaryColour } }, old.z);
      }
      if (result.steps.length >= limits.maxItems) return result;
    }
    return result;
  }
  if (!pool.length) return fail("No unlocked pieces for this border.");
  result.layoutUsed = "border";
  const clear = tiles.filter(t => grid.isClearForBuilding(t.x, t.y, false) && !t.isParkEntrance &&
    !t.spans?.some(s => s.kind !== "wall"));
  const keep = scope.kind === "zone" ? spareBuildSite(grid, clear, context.keepClear) : context.keepClear;
  const track = new Set(scope.rideTiles.map(t => tileKey(t.x, t.y)));
  const edges: Edge[] = [];
  let existing = 0;
  const hasWall = (t: TileSummary, dir: number) => t.walls?.some(w => w.direction === dir) ||
    (!t.walls && t.spans?.some(s => s.kind === "wall"));
  for (const t of clear) {
    if (keep.has(tileKey(t.x, t.y))) continue;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const n = grid.get(t.x + dx, t.y + dy);
      if (!n?.owned || n.hasEntrance || n.isParkEntrance || reserved(n)) continue;
      // Always build from open land. Never divide paths, abut a connected
      // path edge, or put a barrier between a gardener and a flower.
      const ride = n.hasTrack && track.has(tileKey(n.x, n.y));
      if (!n.hasPath && !ride && !n.waterHeight && !n.hasScenery) continue;
      if (n.hasPath && ((n.pathEdges & (1 << (dir ^ 2))) || n.pathZ !== n.surfaceZ ||
        n.pathSlopeDir !== null || n.hasTrack)) continue;
      if (n.hasScenery && !ride && !n.waterHeight && !n.hasPath && !n.hasSmallScenery) continue;
      if (grid.hasWallBetween(t.x, t.y, dir) || hasWall(t, dir) || hasWall(n, dir ^ 2)) { existing++; continue; }
      edges.push({ tile: t, dir, line: dx ? t.x : t.y, along: dx ? t.y : t.x,
        path: n.hasPath ? n : undefined, score: ride ? 4 : n.pathIsQueue ? 3 : n.hasPath ? 2 : 1 });
    }
  }
  let left = Math.min(limits.maxItems, Math.ceil((edges.length + existing) * limits.coverage) - existing);
  if (left <= 0) return existing ? fail("Existing borders meet this density.") : result;
  // Prefer long straight runs. Start near the target and keep a single material where possible.
  edges.sort((a, b) => b.score - a.score || a.dir - b.dir || a.line - b.line || a.along - b.along);
  const runs: Edge[][] = [];
  for (const e of edges) {
    const last = runs.at(-1)?.at(-1);
    if (!last || last.dir !== e.dir || last.line !== e.line || last.along + 1 !== e.along || last.score !== e.score)
      runs.push([]);
    runs.at(-1)!.push(e);
  }
  runs.sort((a, b) => b[0]!.score - a[0]!.score || b.length - a.length ||
    manhattan(a[0]!.tile, scope.center) - manhattan(b[0]!.tile, scope.center));
  const rank = (o: LoadedObjectSummary) => (opts.colorTheme && !(o.flags! & wallPaint) ? 1000 : 0) +
    Math.abs(o.height! - (style === "walls" ? 32 : 16)) * 10 + (o.price ?? 0);
  pool.sort((a, b) => rank(a) - rank(b));
  const bordered = new Set<TileSummary>();
  for (const run of runs) for (const { tile: t, dir, path } of run) {
    // Leave an expansion side on ordinary paths even on repeat jobs.
    if (path && !path.pathIsQueue && (bordered.has(path) || !DIR_DELTAS.some(d => {
      const other = grid.get(path.x + d.dx, path.y + d.dy);
      return other && other !== t && !(path.pathEdges & (1 << d.dir)) &&
        grid.isClearForBuilding(other.x, other.y, false) && !hasWall(other, d.dir ^ 2) &&
        !grid.hasWallBetween(path.x, path.y, d.dir);
    }))) continue;
    for (const o of pool) {
      if (t.slope && (o.flags! & FLAT)) continue;
      if (add(t, { action: "wallplace", args: { x: tileToWorld(t.x), y: tileToWorld(t.y),
        edge: dir, z: 0, object: o.index, ...colours } }, t.surfaceZ)) {
        if (path) bordered.add(path);
        if (--left <= 0) return result;
        break;
      }
    }
  }
  return result;
}
