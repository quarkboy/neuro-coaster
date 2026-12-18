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
import type { ActionExecutionFeedback } from "../engine.ts";
import type { LiveContext } from "./context.ts";
import { serviceMessages } from "../messages.ts";

const intervals = [10, 20, 30, 45, 60, 120];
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

async function quote(ctx: LiveContext, calls: EngineActionCall[], request: ServiceRequest, job: string) {
  const { results } = await ctx.client.queryBatch(calls);
  if (results.length !== calls.length || results.some((r) => !r.ok)) return fail(describeEngineError(results));
  const snapshot = await ctx.client.getSnapshot();
  const cost = snapshot.attendance?.noMoney ? 0 : results.reduce((v, r) => v + Math.max(0, r.cost), 0);
  if (request.max_cost_dollars === undefined)
    return done(serviceMessages.quoted(job, cost, request.action === "extend_queue"));
  if (cost > Math.floor(request.max_cost_dollars * 10) || (cost > 0 && cost > snapshot.cash))
    return fail(serviceMessages.tooExpensive(job, cost));
  return null;
}

async function accessJob(ctx: LiveContext, ride: RideSummary, request: ServiceRequest, job: AccessJob) {
  const st = ride.stations.find((s) => (s.stationIndex ?? 0) === (request.station ?? 0));
  if (!st) return fail(serviceMessages.noStation());
  // Only new path tiles are added. Closing stops new arrivals. Riders can finish on board.
  if (job === "extend_queue" && request.max_cost_dollars !== undefined && ride.status !== "closed")
    return fail(serviceMessages.closeToExtend());
  const grid = await ctx.world.getGrid();
  const revision = ctx.world.getRevision();
  const before = rideAccess(grid)(ride.id, st);
  let route = planAccess(grid, ride, st, job);
  let planningGrid = grid;
  if (!route) {
    const snapshot = await ctx.client.getSnapshot();
    const reservations = await ctx.client.listReservations(true);
    const blocked = new Set(
      reservations.reservations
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
  if (!route) return fail(serviceMessages.noRoute());
  const steps = pathSteps(route, (await ctx.catalog.load()).pathStyle);
  const clearing = await clearingFor(
    ctx,
    planningGrid,
    route.filter((p) => p.baseZ >= grid.get(p.x, p.y)!.surfaceZ),
  );
  const label = serviceMessages.accessJob(job, ride.id, steps.length, clearing ? clearingLabel(clearing) : undefined);
  if (clearing) {
    if (!Number.isFinite(clearing.cost)) return fail(serviceMessages.plantsFixed());
    if (request.max_cost_dollars === undefined)
      return done(serviceMessages.clearingQuoted(label));
    if (clearing.cost > Math.floor(request.max_cost_dollars * 10)) return fail(serviceMessages.plantsOverCap());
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
    if (check) return clearing ? fail(serviceMessages.afterClearing(check.message)) : check;
    const fresh = await ctx.world.getGrid();
    if (
      (!clearing && revision !== ctx.world.getRevision()) ||
      route.some((p) => {
        const t = fresh.get(p.x, p.y);
        return !t || t.hasPath || t.hasEntrance || t.hasScenery;
      })
    )
      return fail(serviceMessages.siteChanged());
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
      return done(serviceMessages.connected(label, after.queue.length));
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
    return fail(serviceMessages.notConnected(label, removed, undo.length));
  });
}

export async function serviceRide(ctx: LiveContext, req: ServiceRequest): Promise<ActionExecutionFeedback> {
  const ride = (await ctx.client.getRides()).find((r) => r.id === req.ride_id);
  if (!ride || ride.classification !== "ride" || !ride.maintenance)
    return fail(serviceMessages.notARide());
  // OpenRCT2 disables vehicle, operating and maintenance tabs on mini golf.
  const golf = ride.type === RideType.MINI_GOLF;
  if (golf && ["trains", "dispatch", "inspection"].includes(req.action))
    return fail(serviceMessages.golfInspect());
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
      return serviceMessages.at(p.x, p.y, contents);
    };
    const trains = ride.operation?.numTrains;
    const load = serviceMessages.loads[m.departFlags & Flag.WAIT_FOR_LOAD_MASK];
    return done(
      [
        serviceMessages.rideLine(ride),
        ...(golf ? [serviceMessages.golfControls()] : [
          serviceMessages.condition(m.reliability, ride.downtime, intervals[m.inspectionInterval]),
          serviceMessages.operation({
            trains,
            cars: ride.operation?.numCarsPerTrain,
            empty: m.empty,
            load: m.departFlags & Flag.WAIT_FOR_LOAD ? (load ?? "unknown") : undefined,
            minWait: m.departFlags & Flag.WAIT_FOR_MINIMUM_LENGTH ? m.minWait : undefined,
            maxWait: m.departFlags & Flag.WAIT_FOR_MAXIMUM_LENGTH ? m.maxWait : undefined,
          }),
        ]),
        ...ride.stations.map((s) => {
          const a = access(id, s);
          return serviceMessages.station({
            index: s.stationIndex ?? 0,
            hasEntrance: s.hasEntrance,
            entranceOK: a.entranceOK,
            entranceAt: s.hasEntrance && !a.entranceOK ? describe(a.approach ?? a.queue.at(-1) ?? doorstep(s.entrance)) : "",
            hasExit: s.hasExit,
            exitOK: a.exitOK,
            exitAt: s.hasExit && !a.exitOK ? describe(doorstep(s.exit)) : "",
            queueTiles: a.queue.length,
            queueMinutes: s.queueMinutes ?? 0,
          });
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
    if (index < 0) return fail(serviceMessages.inspectionChoices());
    if (m.inspectionInterval === index) return done(serviceMessages.inspectionUnchanged());
    setting(Setting.INSPECTION_INTERVAL, index);
  } else if (req.action === "refurbish") {
    if (ride.status !== "closed" || !m.empty) return fail(serviceMessages.needsClosure());
    if (ride.brokenDown || ride.crashed) return fail(serviceMessages.fixBeforeRefurbish());
    calls.push({ action: "ridedemolish", args: { ride: id, modifyType: RideModifyType.RENEW } });
    const check = await quote(ctx, calls, req, serviceMessages.refurbishment(id));
    if (check) return check;
  } else {
    const spec = ride.operation && (await ctx.catalog.coasterSpec(ride.type, ride.operation.objectIndex));
    if (!spec?.hasTrack || !ride.operation) return fail(serviceMessages.needsTrack());
    if (req.action === "trains") {
      if (ride.status !== "closed" || !m.empty) return fail(serviceMessages.needsClosure());
      if (ride.brokenDown || ride.crashed) return fail(serviceMessages.fixBeforeVehicles());
      if (
        req.cars_per_train !== undefined &&
        (req.cars_per_train < spec.minCarsPerTrain || req.cars_per_train > spec.maxCarsPerTrain)
      )
        return fail(serviceMessages.carsRange(spec.minCarsPerTrain, spec.maxCarsPerTrain));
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
      if (!calls.length) return done(serviceMessages.dispatchUnchanged());
    }
  }
  if (!calls.length) return fail(serviceMessages.nothingRequested());
  const result = await ctx.scenes.act(
    calls.map((c) => ({ ...c, rideService: true })),
    true,
  );
  if (result.completedCount !== calls.length)
    return fail(serviceMessages.partlyApplied(result.completedCount, calls.length, describeEngineError(result.results)));
  const after = (await ctx.client.getRides()).find((r) => r.id === id);
  if (!after?.maintenance) return fail(serviceMessages.stateUnavailable());
  const next = after.maintenance;
  const values = new Map<number, number>([
    [Setting.DEPARTURE, next.departFlags],
    [Setting.MIN_WAITING_TIME, next.minWait],
    [Setting.MAX_WAITING_TIME, next.maxWait],
    [Setting.INSPECTION_INTERVAL, next.inspectionInterval],
  ]);
  if (calls.some((c) => c.action === "ridesetsetting" && values.get(Number(c.args.setting)) !== c.args.value))
    return fail(serviceMessages.settingsLost());
  if (req.action === "trains")
    return done(serviceMessages.trainsRequested());
  if (req.action === "refurbish")
    return done(serviceMessages.refurbished(id, result.results[0]!.cost));
  return done(serviceMessages.updated(req.action, id));
}
