import {
  RideModifyType,
  dirDelta,
  tileToWorld,
  TrackElemType,
  describeEngineError,
  type EngineActionCall,
  type EngineActionResult,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { availableRideName } from "../solver/ride-names.ts";
import { bindStep, type BuildPlan } from "../solver/build-plan.ts";
import type { Stage, StagedBuild } from "../stage/stage.ts";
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
  onRideCreated?: (rideId: number) => void;
  /** When given, the build is refused if its estimated cost exceeds this (tenths of a dollar). */
  availableCash?: number;
  signal?: AbortSignal;
}

/** Headroom kept on top of the dry-run estimate for steps that cannot be queried. */
export const COST_MARGIN = 200;

function fail(plan: BuildPlan, failure: BuildFailure, error: string): BuildResult {
  return { ok: false, cost: 0, queueTiles: plan.queueTiles, exitTiles: plan.exitTiles, failure, error };
}

/**
 * Runs one build plan against the live game.
 *
 * 1. Offers the build to the stage. One that can drive the game's own windows
 *    takes it on (`StagedBuild`) and may already create the ride, or place a
 *    whole track design, by clicking through them.
 * 2. Creates the ride itself if the plan has one and the stage did not.
 * 3. Dry-runs every remaining track and footpath placement with `queryAction`,
 *    so a map that changed since planning (another player, a human) or an
 *    unaffordable build is caught before anything more is placed.
 * 4. Executes the steps: in batches on an instant stage, otherwise one at a
 *    time. Each is first offered to the staged build; a step it does not take
 *    is presented by the stage and run here.
 * 5. On a required step failure takes back what was placed, including the ride.
 *
 * It never substitutes a different site; choosing what to do next is the caller's job.
 */
export async function executeBuildPlan(
  client: IpcClient,
  plan: BuildPlan,
  stage: Stage,
  options: ExecuteBuildOptions = {},
): Promise<BuildResult> {
  const staged = stage.instant ? null : ((await stage.beginBuild?.(plan, options.signal)) ?? null);
  try {
    return await runBuildPlan(client, plan, stage, options, staged);
  } finally {
    await staged?.end().catch(() => {});
  }
}

export async function runBuildPlan(
  client: IpcClient,
  plan: BuildPlan,
  stage: Stage,
  options: ExecuteBuildOptions,
  staged: StagedBuild | null,
  existingRideId?: number,
): Promise<BuildResult> {
  let rideId = existingRideId;
  let cost = 0;

  if (existingRideId === undefined && staged?.rideId !== undefined) {
    rideId = staged.rideId;
    cost += staged.cost;
  } else if (existingRideId === undefined && plan.ride) {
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

  if (rideId !== undefined && existingRideId === undefined) options.onRideCreated?.(rideId);
  const calls = plan.steps.map((s) => bindStep(s, rideId));
  const rename = calls.find(c => c.action === "ridesetname");
  let name = plan.label;
  if (rename && rideId !== undefined) {
    name = await availableRideName(client, String(rename.args.name), rideId);
    rename.args = { ...rename.args, name };
  }
  const discardRide = async (): Promise<void> => {
    if (rideId !== undefined && existingRideId === undefined) {
      await client.executeBatch(
        [{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }],
        false,
      );
    }
  };

  // Entrances need their station in place, so only track and footpaths can be queried ahead.
  const dryCalls = calls.filter(
    (c, i) => !staged?.done.has(i) && (c.action === "trackplace" || c.action === "footpathplace"),
  );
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
  const firstDoor = plan.design ? calls.findIndex((c, i) =>
    c.action === "rideentranceexitplace" && !staged?.done.has(i)) : -1;

  const bindDoors = async () => {
    const error = await bindSavedDoors(client, rideId, plan, calls, staged)
      .catch(err => "Could not verify saved station positions: " + String(err));
    if (!error) return true;
    results.push({ ok: false, error: 1, cost: 0, errorMessage: error });
    failure = "engine";
    return false;
  };

  if (stage.instant) {
    while (results.length < calls.length) {
      if (results.length === firstDoor && !(await bindDoors())) break;
      const remaining = calls.slice(results.length, results.length < firstDoor ? firstDoor : undefined);
      const exec = await client.executeBatch(remaining, true);
      results.push(...exec.results);
      if (exec.completedCount === remaining.length) continue;
      // A concurrent rename may have taken our choice. Resume after that
      // optional step, retaining result indices for any later rollback.
      if (exec.results.length !== exec.completedCount + 1 ||
          remaining[exec.completedCount]?.action !== "ridesetname") {
        failure = "engine";
        break;
      }
    }
  } else {
    try {
      for (let i = 0; i < calls.length; i++) {
        if (i === firstDoor && !(await bindDoors())) break;
        if (staged?.done.has(i)) {
          results.push({ ok: true, error: 0, cost: 0 });
          continue;
        }
        const ctx = { index: i, total: calls.length, signal: options.signal };
        let result = (await staged?.step(i, calls[i], ctx)) ?? null;
        if (!result) {
          await stage.presentBuildStep(plan.steps[i], ctx);
          result = (await client.executeBatch([calls[i]], true)).results[0] ?? { ok: false, error: 1, cost: 0 };
        }
        results.push(result);
        if (!result.ok && calls[i].action !== "ridesetname") {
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
    for (const r of results) if (r.ok) cost += r.cost;
    if (rename && !results[calls.indexOf(rename)]?.ok) {
      name = (await client.getRides()).find(r => r.id === rideId)?.name ?? "unnamed ride";
    }
    return {
      ok: true,
      rideId,
      name,
      cost,
      queueTiles: plan.queueTiles,
      exitTiles: plan.exitTiles,
    };
  }

  await undoPlacedPaths(client, calls, results);
  if (existingRideId !== undefined) {
    // A failed finish must leave the live draft editable. Undo only the
    // automatic return, landing and doors appended by this attempt.
    const undo: EngineActionCall[] = [];
    for (let i = results.length - 1; i >= 0; --i) {
      if (!results[i]?.ok) continue;
      const {action,args} = calls[i]!;
      const {x,y,z,trackType,direction,ride,station,isExit} = args;
      if (action === "rideentranceexitplace") {
        undo.push({action:"rideentranceexitremove",args:{x,y,ride,station,isExit}});
      } else if (action === "trackplace") {
        undo.push({action:"trackremove",args:{x,y,z,trackType,direction,sequence:0}});
      }
    }
    if (undo.length) await client.executeBatch(undo,false);
  }
  await discardRide();
  const required = results.filter((_, i) => calls[i]?.action !== "ridesetname");
  return fail(plan, failure, failure === "cancelled" ? "Build cancelled." : describeEngineError(required));
}

/** Resolve each door after track placement. The station slot is assigned by
 * OpenRCT2, and loading and unloading platforms can be at different heights. */
async function bindSavedDoors(
  client: IpcClient, rideId: number | undefined, plan: BuildPlan, calls: EngineActionCall[], staged: StagedBuild | null,
): Promise<string | undefined> {
  if (rideId === undefined) return "Missing ride for saved station.";
  const { pieces } = await client.getRideTracks(rideId);
  for (const [i, call] of calls.entries()) {
    if (call.action !== "rideentranceexitplace" || staged?.done.has(i)) continue;
    const { dx, dy } = dirDelta(Number(call.args.direction));
    const x = Number(call.args.x) + tileToWorld(dx);
    const y = Number(call.args.y) + tileToWorld(dy);
    const station = pieces.find(p => p.rideId === rideId && p.x === x && p.y === y && p.z === plan.steps[i].z &&
      (p.type === TrackElemType.BEGIN_STATION || p.type === TrackElemType.MIDDLE_STATION ||
       p.type === TrackElemType.END_STATION))?.station;
    if (station == null) return "No adjacent station at the saved " + plan.steps[i].kind + " height.";
    call.args.station = station;
  }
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
