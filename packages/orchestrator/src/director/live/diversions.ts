import {
  describeEngineError,
  tileToWorld,
  worldToTile,
  type RideSummary,
  type TileSummary,
} from "@neuro-coaster/protocol";
import { deckKey, findBypass, missingPaths, removable, type Diversion } from "../../solver/path-diversion.ts";
import { returnPaths, rideAccess } from "../../solver/ride-operations.ts";
import { pathSteps } from "../../solver/track-steps.ts";
import { pathToSimulatedSteps, type PlannedPathTile } from "../../solver/pathfinder.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import type { TileGrid } from "../../world/tile-grid.ts";
import type { LiveContext } from "./context.ts";
import { guarded } from "./path-edits.ts";
import { requestPatrols } from "./patrols.ts";
import { formatDollars } from "../currency.ts";

export function accessBaseline(grid: TileGrid, rides: RideSummary[], remove: TileSummary[]) {
  const excluded = new Set(remove.map(deckKey));
  const expected = grid.getReachablePathTiles().filter((t) => !excluded.has(deckKey(t)));
  const returns = [...returnPaths(grid)].filter((k) => !excluded.has(k));
  const access = rideAccess(grid);
  const doors = rides.flatMap((r) =>
    r.stations.map((st) => {
      // A stall has no hut. Preserve every adjacent reachable deck, including
      // the one facing the counter, even if other paths also touch the stall.
      if (
        !st.entrance &&
        !st.exit &&
        remove.some((t) => Math.abs(t.x - worldToTile(st.x)) + Math.abs(t.y - worldToTile(st.y)) <= 1)
      )
        throw new Error("Path serves a shop or station.");
      const { entranceOK, exitOK } = access(r.id, st);
      return { id: r.id, st, entranceOK, exitOK };
    }),
  );
  return { expected, returns, doors };
}

type Baseline = ReturnType<typeof accessBaseline>;

export function accessProblem(grid: TileGrid, baseline: Baseline) {
  const missing = missingPaths(grid, baseline.expected);
  if (missing.length) return missing.length + " regular path tiles disconnected.";
  const back = returnPaths(grid);
  if (baseline.returns.some((k) => !back.has(k))) return "Guest return route lost.";
  const access = rideAccess(grid);
  for (const d of baseline.doors) {
    const now = access(d.id, d.st);
    if ((d.entranceOK && !now.entranceOK) || (d.exitOK && !now.exitOK))
      return "Station access lost at ride #" + d.id + ".";
  }
}

async function refresh(ctx: LiveContext) {
  ctx.world.markDirty({ full: true, rects: [] });
  return ctx.world.getGrid();
}

async function quote(ctx: LiveContext, path: PlannedPathTile[]) {
  const steps = pathSteps(path, (await ctx.catalog.load()).pathStyle);
  if (!steps.length) return { steps, cost: 0 };
  const { reservations } = await ctx.client.listReservations(true);
  if (reservations.some((r) => r.tiles.some((t) => path.some((p) => p.x === t.x && p.y === t.y))))
    throw new Error("Replacement path reserved by another builder.");
  const dry = await ctx.client.queryBatch(steps.map((s) => s.call));
  if (dry.results.length !== steps.length || dry.results.some((r) => !r.ok))
    throw new Error(describeEngineError(dry.results));
  return { steps, cost: dry.results.reduce((n, r) => n + Math.max(0, r.cost), 0) };
}

async function lay(ctx: LiveContext, path: PlannedPathTile[], signal?: AbortSignal, limit = Infinity) {
  const { steps, cost } = await quote(ctx, path);
  if (cost > limit) throw new Error("Repair cost increased. Review the revised quote.");
  const snap = await ctx.client.getSnapshot();
  if (!snap.attendance?.noMoney && snap.cash < cost) throw new Error("Need " + formatDollars(cost) + " for detour.");
  const result = await executeStagedSteps(ctx.client, ctx.stage, steps, true, signal);
  if (result.completedCount !== steps.length)
    throw new Error(
      "Placed " + result.completedCount + "/" + steps.length + " detour tiles. " + describeEngineError(result.results),
    );
  return result.results.reduce((n, r) => n + r.cost, 0);
}

interface Repair {
  id: string;
  park: string;
  tick: number;
  baseline: Baseline;
  change: Diversion;
  route: PlannedPathTile[];
  cost: number;
  message: string;
  prompted: boolean;
}
const repairs = new WeakMap<LiveContext, Repair>();
let sequence = 0;

export function repairPrompt(ctx: LiveContext) {
  const job = repairs.get(ctx);
  if (!job || job.prompted) return;
  job.prompted = true;
  return job.message;
}

// Reuse intact portions of the approved detour. These decks did not exist
// in the baseline and may now form the closest end of the stranded branch.
function repairRoute(grid: TileGrid, baseline: Baseline, change: Diversion) {
  if (!accessProblem(grid, baseline)) return [];
  const gaps = change.bypass.filter((p) => !grid.get(p.x, p.y)?.hasPath);
  if (
    gaps.length &&
    gaps.every((p) => {
      const t = grid.get(p.x, p.y);
      return t?.owned && !t.hasScenery && !t.hasEntrance && !t.walls?.length && !t.isParkEntrance;
    })
  ) {
    const restored = grid.withSimulatedPaths(pathToSimulatedSteps(gaps));
    if (!missingPaths(restored, baseline.expected).length) return gaps;
  }
  return findBypass(grid, baseline.expected, change.remove, new Set(), new Map());
}

async function check(ctx: LiveContext, baseline: Baseline, change: Diversion) {
  const grid = await refresh(ctx);
  const problem = accessProblem(grid, baseline);
  if (!problem) return;
  const route = repairRoute(grid, baseline, change);
  if (!route?.length) return problem + " No safe automatic route. Inspect paths.";
  const estimate = await quote(ctx, route).catch(() => null);
  if (!estimate) return problem + " Replacement route blocked. Inspect paths.";
  const { cost } = estimate;
  const snap = await ctx.client.getSnapshot();
  const id = "repair-" + ++sequence;
  const message =
    problem +
    " Restore " +
    route.length +
    (route.length === 1 ? " tile (~" : " tiles (~") +
    formatDollars(cost) +
    ') with manage_paths(action="reconnect", id="' +
    id +
    '").';
  repairs.set(ctx, {
    id,
    park: snap.parkName,
    tick: snap.date.ticksElapsed,
    baseline,
    change,
    route,
    cost,
    message,
    prompted: false,
  });
  return message;
}

export function pendingRepair(ctx: LiveContext) {
  return repairs.get(ctx)?.message;
}

export async function repairPaths(ctx: LiveContext, id: string) {
  const job = repairs.get(ctx);
  if (!job || job.id !== id) return { ok: false, message: "Expired path repair. Inspect paths." };
  const snap = await ctx.client.getSnapshot();
  repairs.delete(ctx);
  if (job.park !== snap.parkName || job.tick > snap.date.ticksElapsed)
    return { ok: false, message: "Park changed. Inspect paths." };
  const grid = await refresh(ctx);
  const route = repairRoute(grid, job.baseline, job.change);
  let result = "";
  try {
    if (route?.length && JSON.stringify(route) === JSON.stringify(job.route)) {
      result = "Built detour for " + formatDollars(await lay(ctx, route, undefined, job.cost)) + ". ";
    }
  } catch (error) {
    result = String(error) + " ";
  }
  const issue = await check(ctx, job.baseline, job.change);
  if (issue) {
    // A refusal (e.g. insufficient funds) must not generate a force loop.
    const next = repairs.get(ctx);
    if (next) next.prompted = true;
    return { ok: false, message: result + issue };
  }
  return { ok: true, message: result + "Access verified." + (await requestPatrols(ctx)) };
}

export async function divertPaths(ctx: LiveContext, change: Diversion, signal?: AbortSignal) {
  if (pendingRepair(ctx)) throw new Error(pendingRepair(ctx));
  const { remove, bypass } = change;
  const initial = await refresh(ctx);
  if (
    remove.some((p) => {
      const t = initial.get(p.x, p.y);
      return (
        !t ||
        !removable(initial, t) ||
        t.pathZ !== p.pathZ ||
        t.pathEdges !== p.pathEdges ||
        t.pathSlopeDir !== p.pathSlopeDir
      );
    }) ||
    bypass.some((p) => initial.get(p.x, p.y)?.hasPath)
  )
    throw new Error("Path diversion changed. Choose a fresh site.");
  const baseline = accessBaseline(initial, await ctx.client.getRides(), remove);
  let cost = 0;
  let removed = 0;
  const verify = async (newRide?: number) => {
    if (newRide !== undefined) {
      const ride = (await ctx.client.getRides()).find((r) => r.id === newRide);
      for (const st of ride?.stations ?? []) {
        baseline.doors.push({ id: newRide, st, entranceOK: !!st.entrance, exitOK: !!st.exit });
      }
    }
    return check(ctx, baseline, change);
  };
  try {
    signal?.throwIfAborted();
    cost = await lay(ctx, bypass, signal);
    for (const t of remove) {
      signal?.throwIfAborted();
      const live = await refresh(ctx);
      const cut = remove.slice(removed).map((p) => {
        const tile = live.get(p.x, p.y);
        if (!tile || !removable(live, tile) || tile.pathZ !== p.pathZ || tile.pathSlopeDir !== p.pathSlopeDir)
          throw new Error("Path changed or protected.");
        return tile;
      });
      // Use actual reciprocal edges, never simulated path connectivity, as
      // the last check before each individual demolition.
      const problem = accessProblem(live.withoutPaths(cut), baseline);
      if (problem) throw new Error(problem);
      const diversion = bypass.map((p) => {
        const deck = live.get(p.x, p.y);
        if (!deck?.hasPath || deck.pathZ !== p.baseZ || deck.pathIsQueue) throw new Error("Replacement path missing.");
        return { x: p.x, y: p.y, z: p.baseZ, edges: deck.pathEdges, slope: deck.pathSlopeDir };
      });
      const area = [{ x: t.x, y: t.y, z: t.pathZ, edges: cut[0]!.pathEdges, slope: t.pathSlopeDir }];
      cost += await guarded(
        ctx,
        {
          action: "footpathremove",
          args: { x: tileToWorld(t.x), y: tileToWorld(t.y), z: t.pathZ },
          pathRemoval: { area, signs: [], diversion },
        },
        removed,
        remove.length,
        { left: 10 },
      );
      removed++;
    }
  } catch (error) {
    const issue = await verify();
    throw new Error(
      "Stopped after " +
        removed +
        "/" +
        remove.length +
        " cuts. " +
        String(error) +
        " Completed paths retained. " +
        (issue ?? "Access verified." + (await requestPatrols(ctx))),
    );
  }
  const issue = await verify();
  if (issue) throw new Error(issue);
  return { cost, verify };
}
