import { previewPlants, clearForBuild, clearingFor, clearingLabel } from "./vegetation.ts";
import {
  RideSetSetting as Setting,
  RideSetVehicleType as Vehicle,
  RideDepartFlag as Flag,
  RideModifyType,
  RideType,
  describeEngineError,
  type EngineActionCall,
  type RideSummary,
} from "@neuro-coaster/protocol";
import { doorstep, rideAccess } from "../../solver/ride-operations.ts";
import { planAccess, type AccessJob } from "../../solver/ride-access.ts";
import { pathSteps } from "../../solver/track-steps.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import { formatDollars } from "../currency.ts";
import type { ActionExecutionFeedback } from "../engine.ts";
import type { LiveContext } from "./context.ts";

export const intervals = [10, 20, 30, 45, 60, 120];
export interface ServiceRequest {
  ride_id: number;
  station?: number;
  action: "inspect" | "inspection" | "refurbish" | "dispatch" | "trains" | AccessJob;
  minutes?: number;
  dispatch?: "quick" | "balanced" | "full";
  trains?: number;
  cars_per_train?: number;
  max_cost_dollars?: number;
}
const fail = (message: string) => ({ ok: false, message });
const done = (message: string) => ({ ok: true, message });
const needsClosure = "Use update_ride to close it first and wait until empty. Reopen separately after servicing.";

async function quote(ctx: LiveContext, calls: EngineActionCall[], request: ServiceRequest, job: string) {
  const { results } = await ctx.client.queryBatch(calls);
  if (results.length !== calls.length || results.some((r) => !r.ok)) return fail(describeEngineError(results));
  const snapshot = await ctx.client.getSnapshot();
  const cost = snapshot.attendance?.noMoney ? 0 : results.reduce((v, r) => v + Math.max(0, r.cost), 0);
  if (request.max_cost_dollars === undefined)
    return done(job + " quoted at " + formatDollars(cost) + ". No change. " +
      (request.action === "extend_queue" ? "Close the ride first. " : "") + "Repeat with max_cost_dollars to proceed.");
  if (cost > Math.floor(request.max_cost_dollars * 10) || (cost > 0 && cost > snapshot.cash))
    return fail(job + " needs " + formatDollars(cost) + ". Check cash and spending cap.");
  return null;
}

async function accessJob(ctx: LiveContext, ride: RideSummary, request: ServiceRequest, job: AccessJob) {
  const st = ride.stations.find((s) => (s.stationIndex ?? 0) === (request.station ?? 0));
  if (!st) return fail("No such station. Inspect this ride for station numbers.");
  // Only new path tiles are added. Closing stops new arrivals. Riders can finish on board.
  if (job === "extend_queue" && request.max_cost_dollars !== undefined && ride.status !== "closed")
    return fail("Close the ride to extend its queue. No need to wait for riders to exit. Reopen after construction.");
  const grid = await ctx.world.getGrid();
  const revision = ctx.world.getRevision();
  const before = rideAccess(grid)(ride.id, st);
  let route = planAccess(grid, ride, st, job);
  let planningGrid = grid;
  if (!route) {
    const snapshot = await ctx.client.getSnapshot();
    const reservations = await ctx.client.listReservations?.(true);
    const blocked = new Set(
      (reservations?.reservations ?? [])
        .filter((r) => r.agentId !== ctx.agentId)
        .flatMap((r) => r.tiles.map((t) => t.x + "," + t.y)),
    );
    planningGrid = await previewPlants(
      ctx,
      grid,
      blocked,
      !!snapshot.rules?.restrictions.includes("forbidTreeRemoval"),
    );
    if (planningGrid !== grid) route = planAccess(planningGrid, ride, st, job);
  }
  if (!route) return fail("No safe addition found. Check station access, existing queues and one-way signs.");
  const steps = pathSteps(route, (await ctx.catalog.load()).pathStyle);
  const clearing = await clearingFor(
    ctx,
    planningGrid,
    route.filter((p) => p.baseZ >= grid.get(p.x, p.y)!.surfaceZ),
  );
  const label =
    job + " at #" + ride.id + " (" + steps.length + (steps.length === 1 ? " tile)" : " tiles)") + (clearing ? " plus " + clearingLabel(clearing) : "");
  if (clearing) {
    if (!Number.isFinite(clearing.cost)) return fail("Vegetation cannot be removed.");
    if (request.max_cost_dollars === undefined)
      return done(
        label +
          ". No change. Path price checked after clearing. Repeat with max_cost_dollars to allow clearing even if the path fails.",
      );
    if (clearing.cost > Math.floor(request.max_cost_dollars * 10)) return fail("Plant cost exceeds spending cap.");
  }
  return ctx.scenes.scene(label, async () => {
    if (clearing) {
      const reason = await clearForBuild(ctx, clearing, revision, [
        ...route,
        ...clearing.edits.flatMap((e) => e.points),
      ]);
      if (reason) return fail(reason);
    }
    const cap = clearing ? { ...request, max_cost_dollars: request.max_cost_dollars! - clearing.cost / 10 } : request;
    const check = await quote(
      ctx,
      steps.map((s) => s.call),
      cap,
      label,
    );
    if (check) return clearing ? fail("Vegetation cleared. " + check.message) : check;
    const fresh = await ctx.world.getGrid();
    if (
      (!clearing && revision !== ctx.world.getRevision()) ||
      route.some((p) => {
        const t = fresh.get(p.x, p.y);
        return !t || t.hasPath || t.hasEntrance || t.hasScenery;
      })
    )
      return fail("Site changed. Request a new route.");
    const result = await executeStagedSteps(ctx.client, ctx.stage, steps, true);
    ctx.world.markDirty({ full: true, rects: [] });
    const after = rideAccess(await ctx.world.getGrid())(ride.id, st);
    const connected = job === "repair_exit" ? after.exitOK : after.entranceOK;
    const grew = job !== "extend_queue" || after.queue.length >= before.queue.length + steps.length;
    if (
      result.completedCount === steps.length &&
      connected &&
      grew &&
      (!before.exitOK || after.exitOK) &&
      (!before.entranceOK || after.entranceOK)
    ) {
      return done(
        label + " connected. Queue " + after.queue.length + " tiles. Check operations for other rides served.",
      );
    }
    // All steps were on empty tiles. Never remove the old queue or its midway.
    const undo = steps
      .slice(0, result.completedCount)
      .reverse()
      .map(({ call: { args } }) => ({
        action: "footpathremove",
        args: { x: args.x, y: args.y, z: args.z },
      }));
    const removed = undo.length ? (await ctx.client.executeBatch(undo, false)).completedCount : 0;
    ctx.world.markDirty({ full: true, rects: [] });
    return fail(label + " did not connect. Removed " + removed + "/" + undo.length + " additions. Recheck access.");
  });
}

export async function serviceRide(ctx: LiveContext, req: ServiceRequest): Promise<ActionExecutionFeedback> {
  const ride = (await ctx.client.getRides()).find((r) => r.id === req.ride_id);
  if (!ride || ride.classification !== "ride" || !ride.maintenance)
    return fail("Select a ride, excluding shops and facilities.");
  // OpenRCT2 disables vehicle, operating and maintenance tabs on mini golf.
  const golf = ride.type === RideType.MINI_GOLF;
  if (golf && ["trains", "dispatch", "inspection"].includes(req.action))
    return fail("Mini golf has no train, dispatch or inspection interval controls. Inspect station access instead.");
  const m = ride.maintenance;
  const id = ride.id;
  if (req.action === "inspect") {
    const grid = await ctx.world.getGrid();
    const access = rideAccess(grid);
    const describe = (p?: {x:number; y:number}) => {
      if (!p) return "";
      const t = grid.get(p.x,p.y);
      const contents = !t ? "outside map" : t.hasPath ? (t.pathIsQueue ? "queue" : "path") :
        t.hasTrack ? "track" : t.hasEntrance ? "entrance" : t.hasScenery ? "scenery" :
        t.wallEdges ? "wall" : !t.owned ? "unowned" : "clear";
      return " at (" + p.x + "," + p.y + ", " + contents + ")";
    };
    const trains = ride.operation?.numTrains;
    const load = ["quarter", "half", "three quarters", "full", "any"][m.departFlags & Flag.WAIT_FOR_LOAD_MASK];
    return done(
      [
        "#" +
          id +
          " " +
          ride.name +
          " " +
          ride.status +
          (ride.brokenDown ? " broken" : "") +
          (ride.crashed ? " crashed" : ""),
        ...(golf ? ["Mini golf has no train, dispatch or inspection interval controls."] : [
          m.reliability +
            "% reliable, " +
            ride.downtime +
            "% downtime, inspections " +
            (intervals[m.inspectionInterval] ? intervals[m.inspectionInterval] + " min" : "off"),
          (trains ? trains + " trains × " + (ride.operation?.numCarsPerTrain ?? "?") + " cars" : "No active trains") +
            (m.empty ? ", empty" : ", occupied") +
            ", load " +
            (m.departFlags & Flag.WAIT_FOR_LOAD ? (load ?? "unknown") : "off") +
            ", min wait " +
            (m.departFlags & Flag.WAIT_FOR_MINIMUM_LENGTH ? m.minWait + "s" : "off") +
            ", max wait " +
            (m.departFlags & Flag.WAIT_FOR_MAXIMUM_LENGTH ? m.maxWait + "s" : "off"),
        ]),
        ...ride.stations.map((s) => {
          const a = access(id, s);
          return (
            "Station " +
            (s.stationIndex ?? 0) +
            " entrance " +
            (!s.hasEntrance ? "absent" : a.entranceOK ? "connected" : "unreachable" + describe(a.approach ?? a.queue.at(-1) ?? doorstep(s.entrance))) +
            ", exit " +
            (!s.hasExit ? "absent" : a.exitOK ? "connected" : "no route to gate" + describe(doorstep(s.exit))) +
            ", queue " +
            a.queue.length +
            " tiles, " +
            (s.queueMinutes ?? 0) +
            " min"
          );
        }),
      ].join("\n"),
    );
  }
  if (req.action === "repair_exit" || req.action === "repair_entrance" || req.action === "extend_queue")
    return accessJob(ctx, ride, req, req.action);

  const calls: EngineActionCall[] = [];
  const setting = (setting: number, value: number) =>
    calls.push({ action: "ridesetsetting", args: { ride: id, setting, value } });
  if (req.action === "inspection") {
    const index = intervals.indexOf(req.minutes ?? -1);
    if (index < 0) return fail("Choose inspection minutes from 10, 20, 30, 45, 60 or 120.");
    if (m.inspectionInterval === index) return done("Inspection interval already set.");
    setting(Setting.INSPECTION_INTERVAL, index);
  } else if (req.action === "refurbish") {
    if (ride.status !== "closed" || !m.empty) return fail(needsClosure);
    if (ride.brokenDown || ride.crashed) return fail("Resolve the breakdown or crash before refurbishment.");
    calls.push({ action: "ridedemolish", args: { ride: id, modifyType: RideModifyType.RENEW } });
    const check = await quote(ctx, calls, req, "Refurbishment of #" + id);
    if (check) return check;
  } else {
    const spec = ride.operation && (await ctx.catalog.coasterSpec(ride.type, ride.operation.objectIndex));
    if (!spec?.hasTrack || !ride.operation) return fail("Train and dispatch controls require a tracked ride.");
    if (req.action === "trains") {
      if (ride.status !== "closed" || !m.empty) return fail(needsClosure);
      if (ride.brokenDown || ride.crashed) return fail("Resolve ride failures before changing vehicles.");
      if (
        req.cars_per_train !== undefined &&
        (req.cars_per_train < spec.minCarsPerTrain || req.cars_per_train > spec.maxCarsPerTrain)
      )
        return fail("Cars per train must be " + spec.minCarsPerTrain + "–" + spec.maxCarsPerTrain + ".");
      for (const [type, value] of [
        [Vehicle.NUM_CARS_PER_TRAIN, req.cars_per_train],
        [Vehicle.NUM_TRAINS, req.trains],
      ] as const) {
        if (value !== undefined) calls.push({ action: "ridesetvehicle", args: { ride: id, type, value, colour: 0 } });
      }
    } else if (req.action === "dispatch" && req.dispatch) {
      const [min, max, load] = { quick: [5, 15, 4], balanced: [10, 30, 1], full: [15, 60, 3] }[req.dispatch] as [
        number,
        number,
        number,
      ];
      const flags =
        (m.departFlags & ~Flag.WAIT_FOR_LOAD_MASK) |
        Flag.WAIT_FOR_LOAD |
        Flag.WAIT_FOR_MINIMUM_LENGTH |
        Flag.WAIT_FOR_MAXIMUM_LENGTH |
        load;
      if (flags !== m.departFlags) setting(Setting.DEPARTURE, flags);
      if (min !== m.minWait) setting(Setting.MIN_WAITING_TIME, min);
      if (max !== m.maxWait) setting(Setting.MAX_WAITING_TIME, max);
      if (!calls.length) return done("Dispatch already set.");
    }
  }
  if (!calls.length) return fail("Specify the requested ride setting.");
  const result = await ctx.scenes.act(
    calls.map((c) => ({ ...c, rideService: true })),
    true,
  );
  if (result.completedCount !== calls.length)
    return fail(
      result.completedCount + "/" + calls.length + " changes applied. " + describeEngineError(result.results),
    );
  const after = (await ctx.client.getRides()).find((r) => r.id === id);
  if (!after?.maintenance) return fail("Ride state unavailable after service.");
  const next = after.maintenance;
  const values = new Map<number, number>([
    [Setting.DEPARTURE, next.departFlags],
    [Setting.MIN_WAITING_TIME, next.minWait],
    [Setting.MAX_WAITING_TIME, next.maxWait],
    [Setting.INSPECTION_INTERVAL, next.inspectionInterval],
  ]);
  if (calls.some((c) => c.action === "ridesetsetting" && values.get(Number(c.args.setting)) !== c.args.value))
    return fail("The ride did not retain all settings. Inspect it before retrying.");
  if (req.action === "trains")
    return done(
      "Requested train configuration. Test or reopen and inspect actual counts. Station limits can reduce them.",
    );
  if (req.action === "refurbish")
    return done("Refurbished #" + id + " for " + formatDollars(result.results[0]!.cost) + ". Still closed.");
  return done("Updated " + req.action + " on #" + id + ".");
}
