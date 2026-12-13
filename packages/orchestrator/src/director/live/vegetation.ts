import { boundsOfTiles, tileKey, worldToTile, type EngineActionCall, type TileXY } from "@neuro-coaster/protocol";
import { plantEdits, plantFreeGrid, neededPlants, type PlantEdit } from "../../solver/vegetation.ts";
import type { TileGrid } from "../../world/tile-grid.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import type { LiveContext } from "./context.ts";
import { formatDollars } from "../currency.ts";

export interface Clearing {
  edits: PlantEdit[];
  cost: number;
}
const plans = new WeakMap<TileGrid, Map<string, PlantEdit>>();

export async function previewPlants(ctx: LiveContext, grid: TileGrid, reserved: Set<string>, forbidden: boolean) {
  if (forbidden || !ctx.catalog.loadScenery) return grid;
  const catalog = await ctx.catalog.loadScenery().catch(() => null);
  if (!catalog) return grid;
  const edits = plantEdits(grid, catalog, reserved);
  if (!edits.length) return grid;
  const preview = plantFreeGrid(grid, edits);
  plans.set(preview.grid, preview.byTile);
  return preview.grid;
}

// The engine cannot query a path through a standing large tree. Check
// unaffected steps now, then query the complete path again after clearance.
export function pendingPlant(grid: TileGrid, call: EngineActionCall) {
  return (
    call.action === "footpathplace" &&
    plans.get(grid)?.has(tileKey(worldToTile(Number(call.args.x)), worldToTile(Number(call.args.y))))
  );
}

export function plantsFor(grid: TileGrid, tiles: TileXY[]) {
  const byTile = plans.get(grid);
  return byTile ? neededPlants(byTile, tiles) : [];
}

export async function clearingFor(ctx: LiveContext, grid: TileGrid, tiles: TileXY[]): Promise<Clearing | undefined> {
  const edits = plantsFor(grid, tiles);
  if (!edits.length) return;
  const { results } = await ctx.client.queryBatch(edits.map((e) => e.step.call));
  const cost =
    results.length === edits.length && results.every((r) => r.ok)
      ? results.reduce((sum, r) => sum + Math.max(0, r.cost), 0)
      : Infinity;
  return { edits, cost };
}

export async function clearForBuild(ctx: LiveContext, clearing: Clearing, revision: number, tiles: TileXY[]) {
  const { edits, cost } = clearing;
  const steps = edits.map((e) => e.step);
  const snapshot = await ctx.client.getSnapshot();
  const { results } = await ctx.client.queryBatch(steps.map((s) => s.call));
  if (
    snapshot.rules?.restrictions.includes("forbidTreeRemoval") ||
    results.length !== steps.length ||
    results.some((r) => !r.ok) ||
    results.reduce((s, r) => s + Math.max(0, r.cost), 0) > cost ||
    (!snapshot.attendance?.noMoney && cost > snapshot.cash) ||
    ctx.world.changedSince(revision, boundsOfTiles(tiles)!)
  )
    return "Plant clearance changed or no longer affordable. Scan again.";
  const result = await executeStagedSteps(ctx.client, ctx.stage, steps, true);
  ctx.world.markDirty({ full: true, rects: [] });
  const fresh = await ctx.world.getGrid();
  if (
    result.completedCount !== steps.length ||
    edits.some((e) => e.points.some((p) => fresh.get(p.x, p.y)?.hasScenery))
  )
    return "Cleared " + result.completedCount + "/" + steps.length + " plant edits. Site still obstructed. Scan again.";
}

export const clearingLabel = (c: Clearing) => c.edits.length + " vegetation removals, " + formatDollars(c.cost);
