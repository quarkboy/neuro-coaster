import { signNameCall, featurePaint } from "../../solver/features.ts";
import { wallPaint } from "../../solver/walls.ts";
import type { DecoratePlacement } from "../../solver/scenery-space.ts";
import { sceneryContext } from "../../solver/scenery-context.ts";
import type { ColorTheme } from "../../solver/color-themes.ts";
import { DIR_DELTAS, SmallSceneryFlag, describeEngineError, rotateXY, tileKey, worldToTile, type EngineActionCall, type EngineActionResult, type TileXY } from "@neuro-coaster/protocol";
import type { AreaPlan } from "../../solver/area-plan.ts";
import type { BuildStep } from "../../solver/build-plan.ts";
import { planDecorateArea, type CreativeOptions, type DecoratePlan, type DecorateDensity, type DecorateLayout, type DecorateMode, type DecorateTargetType } from "../../solver/scenery.ts";
import {
  countZoneBuildableTiles,
  planTerraformZone,
  type GroundStyle,
  type TerraformOperation,
} from "../../solver/terraform.ts";
import { planFurnishArea, type FurnishOptions } from "../../solver/upkeep.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import type { ActionExecutionFeedback } from "../engine.ts";
import { landscapeMessages } from "../messages.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import type { LiveContext } from "./context.ts";

/**
 * Landscaping: path furniture, scenery and terrain. Each action plans an
 * `AreaPlan` with a pure planner and hands it to `runAreaPlan`, the one place
 * such a plan is budgeted, shown and executed.
 */

/** Tiles highlighted while a job runs; more than this is noise on screen. */
const MAX_HIGHLIGHT_TILES = 24;

interface AreaRunResult {
  applied?: BuildStep[];
  named?: number;
  signs?: number;
  /** Steps that ran successfully, follow-ups included. */
  executed: number;
  /** Whole items done (`executed` of the main steps, in groups of `plan.groupSize`). */
  items: number;
  /** Tenths of a dollar. */
  totalCost: number;
  /** Why nothing ran, when `executed` is 0. */
  error?: string;
}

/**
 * Carries out an area plan as one scene: frames it, then runs as much of it
 * as the game accepts and the budget covers, with the stage showing each
 * edit. The budget is the smaller of the cash in hand and `budgetCapTenths`.
 */
async function runAreaPlan(
  ctx: LiveContext,
  reason: string,
  plan: AreaPlan,
  budgetCapTenths: number | undefined,
  lettering?: { name: string; steps: Set<BuildStep> },
): Promise<AreaRunResult> {
  const apply = () => ctx.scenes.scene(reason, async () => {
    const { cash } = await ctx.client.getSnapshot();
    const budget = Math.min(cash, budgetCapTenths ?? cash);
    await ctx.stage.focus(plan.focus);
    await ctx.stage.setHighlight(plan.tiles.slice(0, MAX_HIGHLIGHT_TILES));
    try {
      const main = await runWithinBudget(ctx, plan.steps, budget, plan.groupSize);
      const result: AreaRunResult = { ...main, items: Math.floor(main.executed / plan.groupSize) };
      if (lettering && main.applied?.length) {
        const signs = main.applied.filter(s => lettering.steps.has(s));
        result.signs = signs.length;
        result.named = signs.length ? await labelSigns(ctx, signs, lettering.name) : 0;
      }
      if (main.executed > 0 && plan.followUpSteps.length > 0) {
        const follow = await runWithinBudget(ctx, plan.followUpSteps, Math.max(0, budget - main.totalCost), 1);
        result.executed += follow.executed;
        result.totalCost += follow.totalCost;
      }
      return result;
    } finally {
      await ctx.stage.setHighlight([]).catch(() => {});
    }
  });
  return ctx.work && plan.steps.length + plan.followUpSteps.length > 4
    ? ctx.work.run(ctx.client, "Area maintenance", apply) : apply();
}

/**
 * Dry-runs `steps`, keeps the groups the game accepts for as long as their
 * running cost fits `maxSpend`, and executes those.
 */
async function runWithinBudget(
  ctx: LiveContext,
  steps: readonly BuildStep[],
  maxSpend: number,
  groupSize: number,
): Promise<{ executed: number; totalCost: number; error?: string; applied?: BuildStep[] }> {
  if (steps.length === 0) return { executed: 0, totalCost: 0 };
  const dry = await ctx.client.queryBatch(steps.map((s) => s.call));

  const chosen: BuildStep[] = [];
  let running = 0;
  for (let i = 0; i + groupSize <= steps.length; i += groupSize) {
    const group = dry.results.slice(i, i + groupSize);
    if (group.length < groupSize || !group.every((r) => r.ok)) continue;
    const groupCost = group.reduce((sum, r) => sum + r.cost, 0);
    if (running + groupCost > maxSpend) {
      if (chosen.length > 0) break;
      return {
        executed: 0,
        totalCost: 0,
        error: landscapeMessages.budgetTooLow(maxSpend, groupCost),
      };
    }
    chosen.push(...steps.slice(i, i + groupSize));
    running += groupCost;
  }
  if (chosen.length === 0) {
    return { executed: 0, totalCost: 0, error: describeEngineError(dry.results) };
  }

  // A failed pedestal must not leave its ornament suspended in mid-air.
  // Reuse the active scenery tool across the batch. A stop can only
  // interrupt between complete groups (e.g. pedestal plus ornament).
  const exec = await executeStagedSteps(ctx.client, ctx.stage, chosen, groupSize > 1, undefined, i => {
    if (i % groupSize === 0) ctx.work?.checkpoint(`Area maintenance, ${i}/${chosen.length} edits processed.`);
  });
  if (groupSize === 2 && exec.completedCount % 2 === 1) {
    const base = chosen[exec.completedCount - 1]!;
    const tile = base.tile!;
    const current = (await ctx.world.getGrid()).get(tile.x, tile.y)?.decoration;
    if (current && current.object === base.call.args.object && current.z === base.z) {
      const undo = await executeStagedSteps(ctx.client, ctx.stage, [{ ...base, call: {
        action: "smallsceneryremove", expectedDecoration: current,
        args: { x: base.call.args.x, y: base.call.args.y, z: current.z, object: current.object, quadrant: current.quadrant },
      } }], true);
      if (undo.results[0]?.ok) {
        return { applied: chosen.slice(0, exec.completedCount - 1), executed: exec.completedCount - 1,
          totalCost: exec.results.reduce((total, r) => total + (r.ok ? r.cost : 0), undo.results[0].cost),
          error: describeEngineError(exec.results) };
      }
    }
  }
  const done = exec.results.filter((r) => r.ok);
  return {
    applied: chosen.filter((_, i) => exec.results[i]?.ok),
    executed: done.length,
    totalCost: done.reduce((sum, r) => sum + r.cost, 0),
    ...(done.length === 0 ? { error: describeEngineError(exec.results) } : {}),
  };
}

// Only committed signs have IDs. Resolve them inside the same staged scene
// and recheck ownership and lettering before each rename.
async function labelSigns(ctx: LiveContext, applied: BuildStep[], name: string) {
  const fresh = await ctx.world.getGrid();
  const names: BuildStep[] = [];
  for (const { tile, call } of applied) {
    if (!tile) continue;
    const type = call.action === "bannerplace" ? "banner" : call.action === "wallplace" ? "wall" : "large_scenery";
    const f = fresh.get(tile.x, tile.y)?.features?.find(f => f.owned && !f.noEntry && f.type === type &&
      f.bannerId !== undefined && f.object === call.args.object && f.direction === (call.args.direction ?? call.args.edge));
    if (f) names.push({ kind: "scenery", tile, z: f.z, call: signNameCall(f, name), usesRide: false });
  }
  const named = await runWithinBudget(ctx, names, 0, 1);
  return named.executed;
}

async function planningInputs(ctx: LiveContext) {
  const [catalog, grid] = await Promise.all([ctx.catalog.load(), ctx.world.getGrid()]);
  return { catalog, grid };
}

export async function furnishArea(
  ctx: LiveContext,
  opts: FurnishOptions & {
    budgetCapTenths?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  // Guest vandalism happens in the simulation without a map_dirty game action.
  // Linking a queue can also change ownership far from the edited tile.
  if (opts.item === "repair_vandalism" || opts.item === "queue_tvs" || (opts.mode && opts.mode !== "add")) {
    ctx.world.markDirty({ full: true, rects: [] });
  }
  // Research can unlock new variants while this park is running.
  const [additions, grid] = await Promise.all([ctx.client.getObjects("footpath_addition"), ctx.world.getGrid()]);
  const plan = planFurnishArea(grid, additions.objects, opts.world, opts);
  if (plan.steps.length === 0) {
    return { ok: false, message: plan.missingReason ?? landscapeMessages.nothingToFurnish(plan.label) };
  }

  const res = await runAreaPlan(ctx, "furnish area", plan, opts.budgetCapTenths);
  if (res.executed === 0) {
    return { ok: false, message: landscapeMessages.furnishFailed(plan.label, res.error) };
  }
  return {
    ok: true,
    message: landscapeMessages.furnished({ mode: opts.mode, tiles: res.items, item: opts.item, where: plan.label, costTenths: res.totalCost }),
  };
}

/** Replan after dry runs so invalid sites and unaffordable picks don't crowd out alternatives. */
export async function validateDecorations(
  client: Pick<LiveContext["client"], "queryBatch">,
  budget: number,
  propose: (accept: (call: EngineActionCall, base?: EngineActionCall) => boolean) => DecoratePlan,
): Promise<DecoratePlan> {
  const checked = new Map<string, EngineActionResult>();
  const key = (call: EngineActionCall) => JSON.stringify(call);
  // Bound IPC on heavily obstructed maps. The last pass uses only confirmed placements.
  for (let round = 0; ; round++) {
    let remaining = budget;
    const pending: EngineActionCall[] = [];
    let failure: string | undefined;
    const plan = propose((call, base) => {
      const group = base ? [base, call] : [call];
      let price = 0;
      const missing: EngineActionCall[] = [];
      for (const action of group) {
        const result = checked.get(key(action));
        if (!result) missing.push(action);
        else if (!result.ok) {
          failure ??= describeEngineError([result]);
          return false;
        } else price += result.cost;
      }
      if (price > remaining) {
        failure = landscapeMessages.budgetTooLow(budget, price);
        return false;
      }
      if (missing.length) {
        if (round >= 8) return false;
        pending.push(...missing);
      }
      remaining -= price;
      return true;
    });
    if (!pending.length) {
      if (!plan.steps.length && failure) plan.missingReason = failure;
      return plan;
    }
    const { results } = await client.queryBatch(pending);
    results.forEach((result, i) => checked.set(key(pending[i]!), result));
  }
}

export async function decorateArea(
  ctx: LiveContext,
  opts: CreativeOptions & {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    layout?: DecorateLayout;
    placement?: DecoratePlacement;
    signText?: string;
    mode?: DecorateMode;
    colorTheme?: ColorTheme;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  const rideId = opts.targetType === "ride" ? opts.targetId : undefined;
  const [catalog, grid, snapshot, reservations, rides, staff] = await Promise.all([
    ctx.catalog.loadScenery(), ctx.world.getGrid(), ctx.client.getSnapshot(),
    ctx.client.listReservations(), rideId === undefined ? opts.world.rides : ctx.client.getRides(), ctx.client.getStaff(),
  ]);
  let rideTrackTiles: TileXY[] | undefined;
  if (opts.targetType === "ride" && opts.targetId !== undefined) {
    const { pieces } = await ctx.client.getRideTracks(opts.targetId).catch(() => ({ pieces: [] }));
    if (pieces.length > 0) {
      rideTrackTiles = [];
      for (const p of pieces) {
        const seg = catalog.segmentsByType.get(p.type);
        const first = seg?.elements[0];
        if (!seg || !first) {
          rideTrackTiles.push({ x: worldToTile(p.x), y: worldToTile(p.y) });
          continue;
        }
        for (const el of seg.elements) {
          const off = rotateXY(el.x, el.y, p.direction & 3);
          rideTrackTiles.push({ x: worldToTile(p.x + off.x), y: worldToTile(p.y + off.y) });
        }
      }
    }
  }
  const reserved = new Set(reservations.reservations.flatMap(r => r.tiles.map(t => tileKey(t.x, t.y))));
  const world = { ...opts.world, rides, staff };
  const context = sceneryContext(grid, world, reserved);
  const budget = Math.min(snapshot.cash, opts.budgetCapTenths ?? snapshot.cash);
  const plan = await validateDecorations(ctx.client, budget, (accept) =>
    planDecorateArea(grid, catalog.smallScenery, catalog.sceneryGroups, world, { ...opts, walls: catalog.walls, features: catalog.features, context, rideTrackTiles, accept }),
  );
  if (plan.steps.length === 0) {
    return {
      ok: false,
      message: landscapeMessages.cannotDecorate(plan.label, plan.missingReason, plan.availableStyles),
    };
  }

  const before = rides.find(r => r.id === rideId);
  const signSteps = new Set(plan.steps.filter(({ call }) => call.action === "bannerplace" ||
    (call.action === "wallplace" && catalog.walls.some(o => o.index === call.args.object && o.isSign)) ||
    (call.action === "largesceneryplace" && catalog.features.some(o => o.type === "large_scenery" &&
      o.index === call.args.object && o.isSign))));
  const defaultText = before?.name || (opts.targetType === "entrance" ? "Welcome!" : plan.label);
  const signName = signSteps.size ? Array.from(opts.signText?.trim() || defaultText).slice(0, 32).join("") : undefined;
  const res = await runAreaPlan(ctx, "decorate area", plan, opts.budgetCapTenths, signName ? { name: signName, steps: signSteps } : undefined);
  if (res.executed === 0) {
    return { ok: false, message: landscapeMessages.decorateFailed(plan.label, res.error) };
  }

  const lettering = !res.signs ? (opts.signText && (!opts.mode || opts.mode === "add") ? " No sign could be built." : "") :
    res.named === res.signs ? ` Text: “${signName}”.` :
    ` Updated text on ${res.named ?? 0} of ${res.signs} signs. Use restyle to retry.`;
  const applied = res.applied ?? [];
  const objects = new Map<string, number>();
  const locations = new Set<string>();
  const pathSide = new Set<string>();
  for (const { tile, call } of applied) {
    if (!tile) continue;
    const key = tileKey(tile.x, tile.y);
    locations.add(key);
    if (DIR_DELTAS.some(d => grid.get(tile.x + d.dx, tile.y + d.dy)?.hasPath)) pathSide.add(key);
    const type = call.action.startsWith("smallscenery") ? "small_scenery" :
      call.action.startsWith("largescenery") ? "large_scenery" :
      call.expectedFeature?.type ?? (call.action.startsWith("wall") ? "wall" : "banner");
    const index = call.action.endsWith("place") ? call.args.object :
      call.expectedFeature?.object ?? call.expectedDecoration?.object ?? call.expectedWall?.object;
    const pool = type === "small_scenery" ? catalog.smallScenery : type === "wall" ? catalog.walls : catalog.features;
    const obj = pool.find(o => o.type === type && o.index === index);
    if (obj) objects.set(obj.name, (objects.get(obj.name) ?? 0) + 1);
  }
  const names = [...objects].sort((a,b) => b[1] - a[1]).map(([name,n]) => n + "× " + name);
  const summary = locations.size && names.length ? " " + names.slice(0, 5).join(", ") +
    (names.length > 5 ? " and " + (names.length - 5) + (names.length === 6 ? " other kind" : " other kinds") : "") +
    " at " + locations.size + (locations.size === 1 ? " site" : " sites") +
    " starting at (" + [...locations][0] + ")." +
    (locations.size > 1 ? " " + pathSide.size + "/" + locations.size + " beside paths." : "") : "";
  const after = before && (await ctx.client.getRides()).find(r => r.id === rideId);
  const excitement = before && after && before.excitement >= 0 && after.excitement >= 0 && before.excitement !== after.excitement
    ? { before: before.excitement, after: after.excitement } : undefined;
  const paints = SmallSceneryFlag.PRIMARY | SmallSceneryFlag.SECONDARY | SmallSceneryFlag.TERTIARY;
  const hasPaint = applied.some(({ call }) => call.action === "smallscenerysetcolour" || call.action === "wallsetcolour" ||
    call.action === "largescenerysetcolour" || call.action === "bannersetcolour" ||
    (call.action === "largesceneryplace" || call.action === "bannerplace" ?
      catalog.features.some(o => o.type === (call.action === "bannerplace" ? "banner" : "large_scenery") &&
        o.index === call.args.object && featurePaint(o)) :
    call.action === "wallplace" ? catalog.walls.some(o => o.index === call.args.object && ((o.flags ?? 0) & wallPaint)) :
    catalog.smallScenery.some(o => o.index === call.args.object && ((o.flags ?? 0) & paints))));
  return {
    ok: true,
    message: landscapeMessages.decorated({
      where: plan.label,
      style: plan.styleUsed,
      layout: plan.layoutUsed,
      placement: opts.placement === "auto" ? undefined : opts.placement,
      mode: opts.mode,
      colorTheme: opts.colorTheme && (hasPaint ? opts.colorTheme : "fixed colors"),
      items: res.executed,
      costTenths: res.totalCost,
      excitement,
    }) + lettering + summary,
  };
}

export async function terraformZone(
  ctx: LiveContext,
  opts: {
    zoneId: number;
    operation: TerraformOperation;
    groundStyle?: GroundStyle;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  const { catalog, grid } = await planningInputs(ctx);
  const plan = planTerraformZone(grid, catalog.terrainSurfaces, opts.world, opts);
  if (plan.steps.length === 0) {
    return { ok: false, message: plan.missingReason ?? landscapeMessages.nothingToTerraform(plan.label) };
  }

  const zone = opts.world.analysis.zones.find((z) => z.id === opts.zoneId);
  const trackUnlocked =
    opts.operation === "flatten_for_building" ||
    opts.operation === "clear_trees" ||
    opts.operation === "fill_water";
  const before = zone && trackUnlocked ? countZoneBuildableTiles(grid, zone) : null;

  const res = await runAreaPlan(ctx, "terraform zone", plan, opts.budgetCapTenths);
  if (res.executed === 0) {
    return {
      ok: false,
      message: landscapeMessages.terraformFailed(opts.operation, plan.label, res.error),
    };
  }
  let unlocked: { clearTiles: number; flatTiles: number } | undefined;
  if (zone && before) {
    const gridAfter = await ctx.world.getGrid();
    const after = countZoneBuildableTiles(gridAfter, zone);
    unlocked = {
      clearTiles: Math.max(0, after.clearTiles - before.clearTiles),
      flatTiles: Math.max(0, after.flatTiles - before.flatTiles),
    };
  }
  return { ok: true, message: landscapeMessages.terraformed(plan.description, res.executed, res.totalCost, unlocked) };
}
