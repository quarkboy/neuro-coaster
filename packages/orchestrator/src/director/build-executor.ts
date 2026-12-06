import {
  RideModifyType,
  describeEngineError,
  type EngineActionCall,
  type EngineActionResult,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { bindStep, type BuildPlan } from "../solver/build-plan.ts";
import type { Stage } from "../stage/stage.ts";
import { formatDollars } from "./presenter.ts";

/** Why a build did not complete. */
export type BuildFailure =
  /** The engine refused the plan up front: the map no longer matches what was planned. */
  | "stale"
  /** The park cannot afford it. */
  | "cash"
  /** The engine refused a step mid-build; everything placed was rolled back. */
  | "engine"
  /** Aborted (shutdown); everything placed was rolled back. */
  | "cancelled";

export interface BuildResult {
  ok: boolean;
  rideId?: number;
  name?: string;
  /** Total cost in tenths of a dollar (0 on failure). */
  cost: number;
  queueTiles: number;
  exitTiles: number;
  failure?: BuildFailure;
  error?: string;
}

export interface ExecuteBuildOptions {
  /** When given, the build is refused if its estimated cost exceeds this (tenths of a dollar). */
  availableCash?: number;
  signal?: AbortSignal;
}

/** Headroom kept on top of the dry-run estimate for steps that cannot be queried. */
const COST_MARGIN = 200;

function fail(plan: BuildPlan, failure: BuildFailure, error: string): BuildResult {
  return { ok: false, cost: 0, queueTiles: plan.queueTiles, exitTiles: plan.exitTiles, failure, error };
}

/**
 * Runs one build plan against the live game.
 *
 * 1. Creates the ride (if the plan has one).
 * 2. Dry-runs every track and footpath placement with `queryAction`, so a map
 *    that changed since planning (another player, a human) or an unaffordable
 *    build is caught before anything is placed.
 * 3. Executes the steps: in one batch on an instant stage, otherwise one at a
 *    time with the stage presenting each step first.
 * 4. On any failure takes back what it placed, including the ride.
 *
 * It never substitutes a different site; choosing what to do next is the caller's job.
 */
export async function executeBuildPlan(
  client: IpcClient,
  plan: BuildPlan,
  stage: Stage,
  options: ExecuteBuildOptions = {},
): Promise<BuildResult> {
  let rideId: number | undefined;
  let cost = 0;

  if (plan.ride) {
    const created = await client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: plan.ride.rideType,
          rideObject: plan.ride.rideObject,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);
    const res = created.results[0];
    const id = res?.data?.ride;
    if (!res?.ok || typeof id !== "number") {
      return fail(plan, "engine", describeEngineError(created.results));
    }
    rideId = id;
    cost += res.cost;
  }

  const calls = plan.steps.map((s) => bindStep(s, rideId));
  const discardRide = async (): Promise<void> => {
    if (rideId !== undefined) {
      await client.executeBatch(
        [{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }],
        false,
      );
    }
  };

  // Entrances need their station in place, so only track and footpaths can be queried ahead.
  const dryCalls = calls.filter((c) => c.action === "trackplace" || c.action === "footpathplace");
  if (dryCalls.length > 0) {
    const dry = await client.queryBatch(dryCalls);
    if (!dry.results.every((r) => r.ok)) {
      await discardRide();
      return fail(plan, "stale", describeEngineError(dry.results));
    }
    const estimate = cost + dry.results.reduce((sum, r) => sum + r.cost, 0) + COST_MARGIN;
    if (options.availableCash !== undefined && estimate > options.availableCash) {
      await discardRide();
      return fail(
        plan,
        "cash",
        `Not enough cash for "${plan.label}" (needs ~${formatDollars(estimate)}, have ${formatDollars(options.availableCash)})`,
      );
    }
  }

  const results: EngineActionResult[] = [];
  let failure: BuildFailure | null = null;

  if (stage.instant) {
    const exec = await client.executeBatch(calls, true);
    results.push(...exec.results);
    if (exec.completedCount !== calls.length) failure = "engine";
  } else {
    try {
      for (let i = 0; i < calls.length; i++) {
        await stage.presentBuildStep(plan.steps[i], { index: i, total: calls.length, signal: options.signal });
        const exec = await client.executeBatch([calls[i]], true);
        results.push(...exec.results);
        if (!exec.results[0]?.ok) {
          failure = "engine";
          break;
        }
      }
    } catch (err) {
      if (!options.signal?.aborted) throw err;
      failure = "cancelled";
    } finally {
      await stage.setHighlight([]).catch(() => {});
    }
  }

  if (failure === null) {
    for (const r of results) cost += r.cost;
    return {
      ok: true,
      rideId,
      name: plan.label,
      cost,
      queueTiles: plan.queueTiles,
      exitTiles: plan.exitTiles,
    };
  }

  await undoPlacedPaths(client, calls, results);
  await discardRide();
  return fail(plan, failure, failure === "cancelled" ? "Build cancelled." : describeEngineError(results));
}

/** Takes back the footpaths a failed build placed, newest first. Track goes with the ride. */
async function undoPlacedPaths(
  client: IpcClient,
  calls: EngineActionCall[],
  results: EngineActionResult[],
): Promise<void> {
  const undo: EngineActionCall[] = [];
  for (let i = results.length - 1; i >= 0; i--) {
    const call = calls[i];
    if (call?.action === "footpathplace" && results[i]?.ok) {
      undo.push({
        action: "footpathremove",
        args: { x: call.args.x, y: call.args.y, z: call.args.z },
      });
    }
  }
  if (undo.length > 0) {
    await client.executeBatch(undo, false);
  }
}

/**
 * Tries plans in order until one builds. For automated placement where no
 * site was chosen in advance (tools, tests); a player-chosen site goes through
 * `executeBuildPlan` so a failure is reported rather than silently relocated.
 */
export async function buildFirstViable(
  client: IpcClient,
  plans: Iterable<BuildPlan>,
  stage: Stage,
  options: ExecuteBuildOptions = {},
): Promise<BuildResult> {
  let last: BuildResult | null = null;
  for (const plan of plans) {
    last = await executeBuildPlan(client, plan, stage, options);
    if (last.ok || last.failure === "cash" || last.failure === "cancelled") {
      return last;
    }
  }
  return last ?? { ok: false, cost: 0, queueTiles: 0, exitTiles: 0, error: "No buildable site found." };
}
