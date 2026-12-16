import { pointKey, DIR_DELTAS, manhattan, rotateXY, tileToWorld, type EngineActionCall,
  type LoadedObjectSummary, type SceneryFeature, type TileSummary, type TileXY } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep, emptyAreaPlan } from "./area-plan.ts";
import type { AreaScope } from "./upkeep.ts";
import type { DecoratePlan, planDecorateArea } from "./scenery.ts";
import { spareBuildSite, type sceneryContext } from "./scenery-context.ts";

export const featureStyles = ["landmarks", "buildings", "signs", "banners"] as const;
type Options = Parameters<typeof planDecorateArea>[4];
type Colours = { primaryColour: number; secondaryColour: number; tertiaryColour: number };

export function featureCategory(o: LoadedObjectSummary) {
  if (o.flags === undefined) return;
  if (o.type === "banner") return "banners";
  if (o.type === "wall") return o.isSign ? "signs" : undefined;
  const first = o.footprint?.[0];
  if (!first || first.x || first.y || first.z || o.isSign === undefined ||
    o.footprint!.some(t => t.x % 32 || t.y % 32 || t.z < 0 || t.zClearance <= 0)) return;
  if (o.isSign) return "signs";
  if (/\bsign\b/i.test(o.name)) return; // fixed, ride-specific lettering
  return /\b(house|tower|hut|tavern|tent|castle|pagoda|building|lodge|temple|barn|church|palace|mill|cabin|fort)\b/i.test(o.name)
    ? "buildings" : "landmarks";
}

export function availableFeatures(features: readonly LoadedObjectSummary[], walls: readonly LoadedObjectSummary[]) {
  const kinds = new Set([...features, ...walls].filter(o => o.availableToBuild === true).map(featureCategory));
  return featureStyles.filter(k => kinds.has(k));
}

export function signNameCall(f: SceneryFeature, name: string): EngineActionCall {
  return { action: f.type === "banner" ? "bannersetname" : "signsetname",
    args: { id: f.bannerId, name }, expectedFeature: f };
}

function footprint(origin: TileXY, obj: LoadedObjectSummary, direction: number) {
  return obj.footprint?.map(t => {
    const off = rotateXY(t.x / 32, t.y / 32, direction);
    return { x: origin.x + off.x, y: origin.y + off.y };
  }) ?? [origin];
}

export function featurePaint(o: LoadedObjectSummary) {
  const flags = o.flags ?? 0;
  if (o.type === "banner") return flags & 1;
  if (o.type === "wall") return flags & 65;
  return (flags & 64) | (flags & 128 ? 0 : flags & 1) | (flags & 256 ? 0 : flags & 2);
}

export function planFeatures(grid: TileGrid, scope: AreaScope, opts: Options, style: string,
  availableStyles: string[], context: ReturnType<typeof sceneryContext>, colours: Colours, limit: number): DecoratePlan {
  const objects = [...(opts.features ?? []), ...(opts.walls ?? []).filter(o => o.isSign)];
  const mode = opts.mode ?? "add";
  const signs = style === "signs" || style === "banners";
  const result: DecoratePlan = { ...emptyAreaPlan(scope.label, { x: tileToWorld(scope.center.x),
    y: tileToWorld(scope.center.y) }, "No safe site for this scenery."), styleUsed: style, availableStyles };
  const fail = (missingReason: string) => ({ ...result, missingReason });
  const anchors = scope.rideTiles.length ? scope.rideTiles : [scope.center];
  const radius = anchors.length > 1 ? 4 : scope.radius;
  const area = new Map<string, TileSummary>();
  for (const a of anchors) for (let x = -radius; x <= radius; x++) {
    for (let y = -radius + Math.abs(x); y <= radius - Math.abs(x); y++) {
      const t = grid.get(a.x + x, a.y + y);
      if (t?.owned) area.set(pointKey(t), t);
    }
  }
  const tiles = [...area.values()];
  const existing = tiles.flatMap(t => t.features ?? []);
  const lookup = (f: SceneryFeature) => objects.find(o => o.type === f.type && o.index === f.object);
  const reserved = (t: TileXY) => context.keepClear.has(pointKey(t));
  const add = (at: TileXY, z: number, call: EngineActionCall, points: TileXY[]) => {
    if (opts.accept && !opts.accept(call)) return false;
    if (!result.steps.length) {
      delete result.missingReason;
      result.focus = { x: tileToWorld(at.x), y: tileToWorld(at.y) };
    }
    result.steps.push(areaStep("scenery", { x: at.x, y: at.y }, call, z));
    result.tiles.push(...points.map(({ x, y }) => ({ x, y })));
    return true;
  };
  if (mode !== "add") {
    if (mode === "restyle" && (!signs || !opts.signText)) return fail("Use sign_text to change lettering. Remove a landmark before replacing it.");
    result.missingReason = "No matching owned objects need this edit.";
    for (const f of existing) {
      const obj = lookup(f);
      if (!obj || !f.owned || f.noEntry || (style !== "auto" && featureCategory(obj) !== style)) continue;
      const points = footprint(f, obj, f.direction);
      if (points.some(p => reserved(p) || !grid.get(p.x, p.y)?.owned)) continue;
      const prefix = f.type === "large_scenery" ? "largescenery" : f.type;
      const loc = { x: tileToWorld(f.x), y: tileToWorld(f.y), z: f.z, direction: f.direction,
        ...(f.type === "large_scenery" ? { tileIndex: 0 } : {}) };
      if (mode === "restyle") {
        if (f.bannerId !== undefined && f.text !== opts.signText) add(f, f.z, signNameCall(f, opts.signText!), points);
      } else if (mode === "remove") {
        add(f, f.z, { action: prefix + "remove", args: loc, expectedFeature: f }, points);
      } else {
        const mask = featurePaint(obj);
        const primaryColour = mask & 1 ? colours.primaryColour : f.primaryColour;
        const secondaryColour = mask & (f.type === "wall" ? 64 : 2) ? colours.secondaryColour : f.secondaryColour;
        const tertiaryColour = f.type === "large_scenery" && mask & 64 ? colours.tertiaryColour : f.tertiaryColour;
        if (primaryColour === f.primaryColour && secondaryColour === f.secondaryColour && tertiaryColour === f.tertiaryColour) continue;
        add(f, f.z, { action: prefix + "setcolour", expectedFeature: f,
          args: { ...loc, primaryColour, ...(f.type === "banner" ? {} : { secondaryColour, tertiaryColour }) } }, points);
      }
      if (result.steps.length >= limit) break;
    }
    return result;
  }
  if (opts.placement && !["auto", "ground"].includes(opts.placement)) return fail("Use automatic or ground placement here.");
  const wallSign = style === "signs" && opts.layout === "border";
  const pool = objects.filter(o => (!opts.objectId || o.identifier === opts.objectId) && o.availableToBuild === true && featureCategory(o) === style &&
    (style !== "signs" || !opts.layout || opts.layout === "auto" || (o.type === "wall") === wallSign));
  if (!pool.length) return fail("No researched objects for this style and layout.");
  const count = existing.filter(f => {
    const o = lookup(f);
    return o && featureCategory(o) === style;
  }).length;
  let left = Math.min(limit, ({ light: 1, medium: 2, lush: 3 })[opts.density] - count);
  if (left <= 0) return fail("Existing scenery meets this density.");
  const clear = (t: TileSummary) => !t.hasPath && !t.hasEntrance && !t.hasTrack && !t.hasScenery &&
    !t.isParkEntrance && !t.wallEdges && !t.spans?.length && !t.waterHeight && !t.slope;
  const keep = scope.kind === "zone" ? spareBuildSite(grid, tiles.filter(clear), context.keepClear) : context.keepClear;
  const occupied = new Set<string>();
  // Keep the last available side of ordinary paths clear, even when several
  // parts of a building touch the same path or another placement in this job.
  function blocksPath(points: TileXY[]) {
    const used = new Set(points.map(pointKey));
    return points.some(p => DIR_DELTAS.some(({ dx, dy, dir }) => {
      const n = grid.get(p.x + dx, p.y + dy);
      if (!n?.hasPath || n.pathIsQueue || grid.hasWallBetween(p.x, p.y, dir)) return false;
      return !DIR_DELTAS.some(d => {
        const other = grid.get(n.x + d.dx, n.y + d.dy);
        return other?.owned && clear(other) && !used.has(pointKey(other)) && !occupied.has(pointKey(other)) &&
          !grid.hasWallBetween(n.x, n.y, d.dir);
      });
    }));
  }
  const centres = existing.filter(f => signs === (f.bannerId !== undefined));
  const chosen: TileXY[] = [...centres];
  const rank = (o: LoadedObjectSummary) => (opts.colorTheme && !featurePaint(o) ? 10000 : 0) +
    (o.type === "wall" ? 500 : 0) + Math.abs((o.footprint?.length ?? 1) - (signs ? 2 : 4)) * 100 + (o.price ?? 0) / 100;
  pool.sort((a, b) => rank(a) - rank(b));
  const sites = tiles.filter(t => !keep.has(pointKey(t)) && (style === "banners" ?
    t.hasPath && (!t.pathIsQueue || scope.kind !== "ride" || t.queueRideId === opts.targetId) &&
    t.pathSlopeDir === null && !t.hasEntrance && !t.isParkEntrance && !t.upperPaths?.length &&
    !t.spans?.some(s => s.kind !== "path") : clear(t))).map(t => {
      const info = context.inspect(t);
      const path = DIR_DELTAS.find(d => grid.get(t.x + d.dx, t.y + d.dy)?.hasPath && !grid.hasWallBetween(t.x, t.y, d.dir));
      const dist = manhattan(scope.center, t);
      return { t, path, sight: info.pathDir, facing: path?.dir ?? info.pathDir ?? 0,
        score: (t.pathIsQueue && scope.kind === "ride" ? 50 : 0) + info.visible + (path ? 10 : 0) - dist };
    }).sort((a, b) => b.score - a.score);
  for (const { t, path, sight, facing } of sites) {
    if (!left) break;
    if (chosen.some(p => manhattan(t, p) < (opts.layout === "clusters" ? 3 : 5))) continue;
    const xy = { x: tileToWorld(t.x), y: tileToWorld(t.y) };
    let accepted = false;
    // Alternate silhouettes within the same category when several are available.
    for (let i = 0; i < pool.length; i++) {
      const o = pool[(i + (signs || opts.colorTheme ? 0 : chosen.length)) % pool.length]!;
      if (o.type === "banner") {
        for (const { dx, dy, dir } of DIR_DELTAS) {
          const n = grid.get(t.x + dx, t.y + dy);
          if (!(t.pathEdges & (1 << dir)) || !n?.owned || !n.hasPath || !(n.pathEdges & (1 << (dir ^ 2))) ||
            n.hasEntrance || n.isParkEntrance || n.pathZ !== t.pathZ || n.pathSlopeDir !== null ||
            reserved(n) || n.spans?.some(s => s.kind === "banner") || grid.hasWallBetween(t.x, t.y, dir)) continue;
          accepted = add(t, t.pathZ, { action: "bannerplace", args: { ...xy, z: t.pathZ, direction: dir,
            object: o.index, primaryColour: colours.primaryColour } }, [t]);
          if (accepted) break;
        }
      } else if (o.type === "wall") {
        // A sign may stand back from a narrow walkway if guests can see it.
        const edge = path?.dir ?? sight;
        if (edge === undefined || occupied.has(pointKey(t)) || blocksPath([t])) continue;
        const d = DIR_DELTAS[edge]!;
        const n = grid.get(t.x + d.dx, t.y + d.dy);
        if (!n?.owned || n.hasEntrance || n.isParkEntrance || reserved(n) || n.hasTrack ||
          (n.hasPath && (n.pathZ !== t.surfaceZ || (n.pathEdges & (1 << (edge ^ 2)))))) continue;
        accepted = add(t, t.surfaceZ, { action: "wallplace", args: { ...xy, z: 0, edge,
          object: o.index, ...colours } }, [t]);
      } else {
        for (let turn = 0; turn < 4; turn++) {
          const direction = (facing + turn) & 3;
          const points = footprint(t, o, direction);
          if (points.some(p => {
            const tile = area.get(pointKey(p));
            return !tile || !clear(tile) || tile.surfaceZ !== t.surfaceZ || occupied.has(pointKey(p)) || keep.has(pointKey(p));
          }) || blocksPath(points)) continue;
          accepted = add(t, t.surfaceZ, { action: "largesceneryplace",
            args: { ...xy, z: 0, direction, object: o.index, ...colours } }, points);
          if (accepted) { for (const p of points) occupied.add(pointKey(p)); break; }
        }
      }
      if (accepted) break;
    }
    if (accepted) { occupied.add(pointKey(t)); chosen.push(t); left--; }
  }
  return result;
}
