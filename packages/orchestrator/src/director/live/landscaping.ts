import { describeEngineError, rotateXY, worldToTile, type TileXY } from "@neuro-coaster/protocol";
import type { AreaPlan } from "../../solver/area-plan.ts";
import type { BuildStep } from "../../solver/build-plan.ts";
import { planDecorateArea, type DecorateDensity, type DecorateTargetType } from "../../solver/scenery.ts";
import {
  countZoneBuildableTiles,
  planTerraformZone,
  type GroundStyle,
  type TerraformOperation,
} from "../../solver/terraform.ts";
import { planFurnishArea, type FurnishItemKind, type FurnishTargetType } from "../../solver/upkeep.ts";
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
): Promise<AreaRunResult> {
  return ctx.scenes.scene(reason, async () => {
    const { cash } = await ctx.client.getSnapshot();
    const budget = Math.min(cash, budgetCapTenths ?? cash);
    await ctx.stage.focus(plan.focus);
    await ctx.stage.setHighlight(plan.tiles.slice(0, MAX_HIGHLIGHT_TILES));
    try {
      const main = await runWithinBudget(ctx, plan.steps, budget, plan.groupSize);
      const result: AreaRunResult = { ...main, items: Math.floor(main.executed / plan.groupSize) };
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
): Promise<{ executed: number; totalCost: number; error?: string }> {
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

  const exec = await executeStagedSteps(ctx.client, ctx.stage, chosen, false);
  const done = exec.results.filter((r) => r.ok);
  return {
    executed: done.length,
    totalCost: done.reduce((sum, r) => sum + r.cost, 0),
    ...(done.length === 0 ? { error: describeEngineError(exec.results) } : {}),
  };
}

async function planningInputs(ctx: LiveContext) {
  const [catalog, grid] = await Promise.all([ctx.catalog.load(), ctx.world.getGrid()]);
  return { catalog, grid };
}

export async function furnishArea(
  ctx: LiveContext,
  opts: {
    targetType: FurnishTargetType;
    targetId?: number;
    item: FurnishItemKind;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  const { catalog, grid } = await planningInputs(ctx);
  const plan = planFurnishArea(grid, catalog.footpathAdditions, opts.world, opts);
  if (plan.steps.length === 0) {
    return { ok: false, message: plan.missingReason ?? landscapeMessages.nothingToFurnish(plan.label) };
  }

  const res = await runAreaPlan(ctx, "furnish area", plan, opts.budgetCapTenths);
  if (res.executed === 0) {
    return { ok: false, message: landscapeMessages.furnishFailed(plan.label, res.error) };
  }
  return {
    ok: true,
    message: landscapeMessages.furnished({ tiles: res.items, item: opts.item, where: plan.label, costTenths: res.totalCost }),
  };
}

export async function decorateArea(
  ctx: LiveContext,
  opts: {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  const { catalog, grid } = await planningInputs(ctx);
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
  const plan = planDecorateArea(grid, catalog.smallScenery, catalog.sceneryGroups, opts.world, {
    ...opts,
    rideTrackTiles,
  });
  if (plan.steps.length === 0) {
    return {
      ok: false,
      message: landscapeMessages.cannotDecorate(plan.label, plan.missingReason, plan.availableStyles),
    };
  }

  const rideId = opts.targetType === "ride" ? opts.targetId : undefined;
  const excitementBefore = await rideExcitement(ctx, rideId);
  const res = await runAreaPlan(ctx, "decorate area", plan, opts.budgetCapTenths);
  if (res.executed === 0) {
    return { ok: false, message: landscapeMessages.decorateFailed(plan.label, res.error) };
  }

  // Shown only when the game has already recalculated the rating, which it does in its own time.
  const excitementAfter = await rideExcitement(ctx, rideId);
  const excitement =
    excitementBefore !== null && excitementAfter !== null && excitementAfter !== excitementBefore
      ? { before: excitementBefore, after: excitementAfter }
      : undefined;
  return {
    ok: true,
    message: landscapeMessages.decorated({
      where: plan.label,
      style: plan.styleUsed,
      items: res.executed,
      costTenths: res.totalCost,
      excitement,
    }),
  };
}

/** A ride's Excitement in hundredths, or null when there is no ride or no rating yet. */
async function rideExcitement(ctx: LiveContext, rideId: number | undefined): Promise<number | null> {
  if (rideId === undefined) return null;
  const ride = (await ctx.client.getRides()).find((r) => r.id === rideId);
  return ride && ride.excitement >= 0 ? ride.excitement : null;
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
