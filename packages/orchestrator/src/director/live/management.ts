import {
  AdCampaignType,
  ENTERTAINER_COSTUMES,
  ParkParameter,
  PatrolAreaMode,
  PeepPickupType,
  RESEARCH_FUNDING_NORMAL,
  ResearchCategoryBit,
  RideModifyType,
  RideStatus,
  RideType,
  StaffOrders,
  StaffType,
  TILE_SIZE,
  describeEngineError,
  tileKey,
  tileToWorld,
  type EngineActionCall,
  type GameSpeed,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import { hasWater, type TileGrid } from "../../world/tile-grid.ts";
import { computeStaffPatrolAssignments, computeZonePatrolBox } from "../../world/zones.ts";
import type {
  ActionExecutionFeedback,
  CrisisEvent,
  GuestActionKind,
  RideStatusChange,
  StaffAction,
} from "../engine.ts";
import {
  clockMessages,
  crisisMessages,
  financeMessages,
  guestMessages,
  rideMessages,
  staffMessages,
} from "../messages.ts";
import { formatInspectReport } from "../presenter.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import { focusCamera } from "./camera-target.ts";
import type { LiveContext } from "./context.ts";

/**
 * Running the park: rides, staff, money, guests, crises and the game clock.
 * Each function is one thing Neuro (or the operator) asked for; what the
 * audience sees of it goes through `ctx.scenes`.
 */

/** Umbrella price set by the "rain" crisis response (tenths of a dollar). */
const RAIN_UMBRELLA_PRICE = 200;
/** Loan taken by the "low cash" crisis response (tenths of a dollar). */
const LOW_CASH_LOAN = 20_000;
/** `parkmarketing.duration` in weeks. */
const AD_CAMPAIGN_WEEKS = 2;

const STAFF_HIRE = {
  hire_handyman: { type: StaffType.HANDYMAN, orders: StaffOrders.HANDYMAN_NO_MOWING, label: "Handyman" },
  hire_mechanic: { type: StaffType.MECHANIC, orders: StaffOrders.MECHANIC_ALL, label: "Mechanic" },
  hire_security: { type: StaffType.SECURITY, orders: StaffOrders.NONE, label: "Security Guard" },
  hire_entertainer: { type: StaffType.ENTERTAINER, orders: StaffOrders.NONE, label: "Entertainer" },
} as const;

const RIDE_STATUS_CODE: Record<RideStatusChange, number> = {
  open: RideStatus.OPEN,
  close: RideStatus.CLOSED,
  test: RideStatus.TESTING,
};

export async function updateRide(
  ctx: LiveContext,
  opts: {
  rideId: number;
  status?: RideStatusChange;
  priceTenths?: number;
  name?: string;
}): Promise<ActionExecutionFeedback> {
  const calls: EngineActionCall[] = [];
  if (opts.name) {
    calls.push({ action: "ridesetname", args: { ride: opts.rideId, name: opts.name } });
  }
  if (opts.priceTenths !== undefined) {
    calls.push({
      action: "ridesetprice",
      args: { ride: opts.rideId, price: opts.priceTenths, isPrimaryPrice: true },
    });
  }
  if (opts.status) {
    calls.push({
      action: "ridesetstatus",
      args: { ride: opts.rideId, status: RIDE_STATUS_CODE[opts.status] },
    });
  }
  if (calls.length === 0) {
    return { ok: false, message: rideMessages.nothingToChange() };
  }
  const res = await ctx.scenes.scene("ride update", () => ctx.scenes.act(calls, false));
  if (!res.results.some((r) => r.ok)) {
    return {
      ok: false,
      message: rideMessages.updateFailed(opts.rideId, describeEngineError(res.results)),
    };
  }
  return { ok: true, message: rideMessages.updated(opts.rideId) };
}

export async function demolishRide(ctx: LiveContext, rideId: number): Promise<ActionExecutionFeedback> {
  const res = await ctx.scenes.scene("ride demolition", () =>
    ctx.scenes.act([{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }]),
  );
  return res.results[0]?.ok
    ? { ok: true, message: rideMessages.demolished(rideId) }
    : { ok: false, message: rideMessages.demolishFailed(rideId, describeEngineError(res.results)) };
}

/** Re-divides the path network between unpinned handymen and mechanics. Best-effort. */
export async function rebalanceStaffPatrolZones(ctx: LiveContext): Promise<void> {
  try {
    const [grid, rides, staff] = await Promise.all([
      ctx.world.getGrid(),
      ctx.client.getRides(),
      ctx.client.getStaff(),
    ]);
    const unpinned = staff.filter((s) => !ctx.pinnedStaffIds.has(s.id));
    const assignments = computeStaffPatrolAssignments(grid, rides, unpinned);
    if (assignments.length === 0) return;

    const calls: EngineActionCall[] = [];
    for (const a of assignments) {
      if (a.staffType === "handyman") {
        calls.push({
          action: "staffsetorders",
          args: { id: a.staffId, staffOrders: StaffOrders.HANDYMAN_NO_MOWING },
        });
      }
      calls.push({
        action: "staffsetpatrolarea",
        args: { id: a.staffId, x1: TILE_SIZE, y1: TILE_SIZE, x2: TILE_SIZE, y2: TILE_SIZE, mode: PatrolAreaMode.CLEAR_ALL },
      });
      for (const box of a.boxes) {
        calls.push({
          action: "staffsetpatrolarea",
          args: { id: a.staffId, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, mode: PatrolAreaMode.SET },
        });
      }
    }
    await ctx.scenes.act(calls, false);
  } catch {
    // Patrol zones are a nicety; a failure here must not fail the action that triggered it.
  }
}

export function manageStaff(
  ctx: LiveContext,
  opts: { action: StaffAction; staffId?: number; zoneId?: number; world?: DirectorWorldView },
): Promise<ActionExecutionFeedback> {
  return ctx.scenes.scene("staff", () => changeStaff(ctx, opts));
}

async function changeStaff(
  ctx: LiveContext,
  opts: { action: StaffAction; staffId?: number; zoneId?: number; world?: DirectorWorldView },
): Promise<ActionExecutionFeedback> {
  if (opts.action === "fire") {
    if (opts.staffId === undefined) {
      return { ok: false, message: staffMessages.fireNeedsId() };
    }
    const res = await ctx.scenes.act([{ action: "stafffire", args: { id: opts.staffId } }]);
    if (res.results[0]?.ok) {
      ctx.pinnedStaffIds.delete(opts.staffId);
      await rebalanceStaffPatrolZones(ctx);
      return { ok: true, message: staffMessages.fired(opts.staffId) };
    }
    return {
      ok: false,
      message: staffMessages.fireFailed(opts.staffId, describeEngineError(res.results)),
    };
  }

  let targetZone: ZoneSummary | undefined;
  let staffBeforeIds: Set<number> | undefined;
  if (opts.zoneId !== undefined) {
    const zones = opts.world?.analysis.zones ?? [];
    targetZone = zones.find((z) => z.id === opts.zoneId);
    if (!targetZone) {
      return { ok: false, message: staffMessages.unknownZone(opts.zoneId) };
    }
    staffBeforeIds = new Set((await ctx.client.getStaff()).map((s) => s.id));
  }

  const spec = STAFF_HIRE[opts.action];
  let costumeIndex = 0;
  if (spec.type === StaffType.ENTERTAINER) {
    const dry = await ctx.client.queryBatch(
      ENTERTAINER_COSTUMES.map((costume) => ({
        action: "staffhire",
        args: { autoPosition: true, staffType: spec.type, costumeIndex: costume, staffOrders: spec.orders },
      })),
    );
    const available = dry.results.findIndex((r) => r.ok);
    if (available === -1) {
      return { ok: false, message: staffMessages.noCostumes() };
    }
    costumeIndex = ENTERTAINER_COSTUMES[available];
  }

  const res = await ctx.scenes.act([
    {
      action: "staffhire",
      args: { autoPosition: true, staffType: spec.type, costumeIndex, staffOrders: spec.orders },
    },
  ]);
  if (!res.results[0]?.ok) {
    return { ok: false, message: staffMessages.hireFailed(spec.label, describeEngineError(res.results)) };
  }

  if (targetZone) {
    const dataPeep = (res.results[0].data as { peep?: unknown } | undefined)?.peep;
    let hiredId = typeof dataPeep === "number" ? dataPeep : undefined;
    if (hiredId === undefined) {
      const expectedType = opts.action.replace("hire_", "");
      const after = await ctx.client.getStaff();
      const added = after.filter((s) => s.staffType === expectedType && !staffBeforeIds?.has(s.id));
      hiredId = added.sort((a, b) => b.id - a.id)[0]?.id;
    }
    if (hiredId !== undefined) {
      const box = computeZonePatrolBox(await ctx.world.getGrid(), targetZone);
      ctx.pinnedStaffIds.add(hiredId);
      await ctx.scenes.act(
        [
          {
            action: "staffsetpatrolarea",
            args: { id: hiredId, x1: TILE_SIZE, y1: TILE_SIZE, x2: TILE_SIZE, y2: TILE_SIZE, mode: PatrolAreaMode.CLEAR_ALL },
          },
          {
            action: "staffsetpatrolarea",
            args: { id: hiredId, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, mode: PatrolAreaMode.SET },
          },
        ],
        false,
      );
      return { ok: true, message: staffMessages.hiredInZone(spec.label, targetZone.name) };
    }
  }

  if (opts.action === "hire_handyman" || opts.action === "hire_mechanic") {
    await rebalanceStaffPatrolZones(ctx);
    return { ok: true, message: staffMessages.hired(spec.label, true) };
  }
  return { ok: true, message: staffMessages.hired(spec.label, false) };
}

export async function manageFinances(
  ctx: LiveContext,
  opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: keyof typeof ResearchCategoryBit;
    adCampaign?: keyof typeof AdCampaignType;
    rideId?: number;
  },
): Promise<ActionExecutionFeedback> {
  const calls: EngineActionCall[] = [];

  if (opts.loanDeltaTenths !== undefined) {
    const snap = await ctx.client.getSnapshot();
    const target = Math.max(0, Math.min(snap.maxBankLoan, snap.bankLoan + opts.loanDeltaTenths));
    calls.push({ action: "parksetloan", args: { value: target } });
  }
  if (opts.parkEntryFeeTenths !== undefined) {
    calls.push({ action: "parksetentrancefee", args: { value: Math.max(0, opts.parkEntryFeeTenths) } });
  }
  if (opts.researchFocus) {
    calls.push({
      action: "parksetresearchfunding",
      args: { priorities: ResearchCategoryBit[opts.researchFocus], fundingAmount: RESEARCH_FUNDING_NORMAL },
    });
  }
  if (opts.adCampaign) {
    calls.push({
      action: "parkmarketing",
      args: {
        type: AdCampaignType[opts.adCampaign],
        item: opts.adCampaign === "ride_voucher" ? (opts.rideId ?? 0) : 0,
        duration: AD_CAMPAIGN_WEEKS,
      },
    });
  }

  if (calls.length === 0) {
    return { ok: false, message: financeMessages.nothingToChange() };
  }
  const res = await ctx.scenes.scene("finances", () => ctx.scenes.act(calls, false));
  return res.results.some((r) => r.ok)
    ? { ok: true, message: financeMessages.updated() }
    : { ok: false, message: financeMessages.updateFailed(describeEngineError(res.results)) };
}

export async function guestAction(
  ctx: LiveContext,
  opts: {
    guestId: number;
    action: GuestActionKind;
    name?: string;
    zoneId?: number;
    world: DirectorWorldView;
  },
): Promise<ActionExecutionFeedback> {
  if (opts.action === "rename") {
    const res = await ctx.scenes.scene("guest rename", () =>
      ctx.scenes.act([{ action: "guestsetname", args: { peep: opts.guestId, name: opts.name ?? "VIP" } }]),
    );
    return res.results[0]?.ok
      ? { ok: true, message: guestMessages.renamed(opts.guestId, opts.name) }
      : {
          ok: false,
          message: guestMessages.renameFailed(opts.guestId, describeEngineError(res.results)),
        };
  }

  const guest = opts.world.guests.sampleGuests.find((g) => g.id === opts.guestId);
  if (!guest) {
    return { ok: false, message: guestMessages.notFound(opts.guestId) };
  }

  if (opts.action === "move_to_zone") {
    const zone = opts.world.analysis.zones.find((z) => z.id === opts.zoneId);
    if (!zone) {
      return { ok: false, message: guestMessages.zoneNotFound(opts.zoneId ?? 0) };
    }
    const target = findZonePathTile(await ctx.world.getGrid(), zone);
    if (!target) {
      return { ok: false, message: guestMessages.noPathInZone(zone.name) };
    }
    const res = await ctx.scenes.scene("guest move", () =>
      ctx.scenes.act([
        {
          action: "peeppickup",
          args: { type: PeepPickupType.PICKUP, id: guest.id, x: guest.x, y: 0, z: 0, playerId: 0 },
        },
        {
          action: "peeppickup",
          args: { type: PeepPickupType.PLACE, id: guest.id, x: target.x, y: target.y, z: target.z, playerId: 0 },
        },
      ]),
    );
    return res.completedCount === 2
      ? { ok: true, message: guestMessages.moved(guest.name, zone.name) }
      : { ok: false, message: guestMessages.moveFailed(describeEngineError(res.results)) };
  }

  const water = findWaterTile(await ctx.world.getGrid());
  if (!water) {
    return { ok: false, message: guestMessages.noWater() };
  }
  const res = await ctx.scenes.scene("guest drop", () =>
    ctx.scenes.act([
      {
        action: "peeppickup",
        args: { type: PeepPickupType.PICKUP, id: guest.id, x: guest.x, y: 0, z: 0, playerId: 0 },
      },
      {
        action: "peeppickup",
        args: { type: PeepPickupType.PLACE, id: guest.id, x: water.x, y: water.y, z: water.z, playerId: 0 },
      },
    ]),
  );
  return res.completedCount === 2
    ? { ok: true, message: guestMessages.dropped(guest.name) }
    : { ok: false, message: guestMessages.dropFailed(describeEngineError(res.results)) };
}

export async function resolveCrisis(
  ctx: LiveContext,
  crisis: CrisisEvent,
  choice: number,
  world: DirectorWorldView,
): Promise<ActionExecutionFeedback> {
  if (crisis.kind === "rain" && choice === 1) {
    const kiosks = world.rides.filter((r) => r.type === RideType.INFORMATION_KIOSK);
    if (kiosks.length === 0) {
      return { ok: true, message: crisisMessages.noKiosks() };
    }
    const res = await ctx.scenes.scene("umbrella prices", () =>
      ctx.scenes.act(
        kiosks.map((k) => ({
          action: "ridesetprice",
          args: { ride: k.id, price: RAIN_UMBRELLA_PRICE, isPrimaryPrice: false },
        })),
        false,
      ),
    );
    return res.completedCount > 0
      ? {
          ok: true,
          message: crisisMessages.umbrellasRaised(RAIN_UMBRELLA_PRICE, res.completedCount),
        }
      : { ok: false, message: crisisMessages.umbrellasFailed() };
  }
  if (crisis.kind === "ride_breakdown") {
    if (choice === 1) {
      const hired = await manageStaff(ctx, { action: "hire_mechanic" });
      let focusedMessage: string | undefined;
      if (crisis.rideId !== undefined) {
        const cam = await focusCamera(ctx, { targetType: "ride", targetId: crisis.rideId, world }).catch(() => null);
        if (cam?.ok) focusedMessage = cam.message;
      }
      return {
        ok: hired.ok,
        message: crisisMessages.breakdownHandled(hired.message, focusedMessage),
      };
    }
    if (choice === 2 && crisis.rideId !== undefined) {
      return updateRide(ctx, { rideId: crisis.rideId, status: "close" });
    }
  }
  if (crisis.kind === "vehicle_crash") {
    if (choice === 1) {
      const targets = new Map<number, { id: number; name: string }>();
      if (crisis.rideId !== undefined) {
        const match = world.rides.find((r) => r.id === crisis.rideId);
        targets.set(crisis.rideId, {
          id: crisis.rideId,
          name: match?.name ?? `Ride #${crisis.rideId}`,
        });
      }
      for (const r of world.rides) {
        if (r.crashed) {
          targets.set(r.id, { id: r.id, name: r.name });
        }
      }
      if (targets.size === 0) {
        return { ok: false, message: crisisMessages.noCrashedRides() };
      }
      const calls: EngineActionCall[] = [];
      for (const id of targets.keys()) {
        // OpenRCT2 clears `RideFlag::crashed` and trains when closing an already-closed ride.
        calls.push(
          { action: "ridesetstatus", args: { ride: id, status: RideStatus.CLOSED } },
          { action: "ridesetstatus", args: { ride: id, status: RideStatus.CLOSED } },
        );
      }
      const res = await ctx.scenes.scene("crash reset", () => ctx.scenes.act(calls, false));
      const firstId = [...targets.keys()][0];
      if (firstId !== undefined) {
        await focusCamera(ctx, { targetType: "ride", targetId: firstId, world }).catch(() => {});
      }
      if (!res.results.some((r) => r.ok)) {
        return { ok: false, message: crisisMessages.crashResetFailed(describeEngineError(res.results)) };
      }
      return { ok: true, message: crisisMessages.crashReset([...targets.values()]) };
    }
    if (crisis.rideId !== undefined) {
      await focusCamera(ctx, { targetType: "ride", targetId: crisis.rideId, world }).catch(() => {});
    }
    return { ok: true, message: crisisMessages.crashLeftAsIs(formatInspectReport("rides", world)) };
  }
  if (crisis.kind === "low_rating" && choice === 1) {
    return manageStaff(ctx, { action: "hire_handyman" });
  }
  if (crisis.kind === "low_cash" && choice === 1) {
    return manageFinances(ctx, { loanDeltaTenths: LOW_CASH_LOAN });
  }
  return { ok: true, message: crisisMessages.acknowledged(crisis.eventId) };
}

export async function setGameSpeed(ctx: LiveContext, speed: GameSpeed): Promise<ActionExecutionFeedback> {
  const res = await ctx.client.executeBatch([{ action: "gamesetspeed", args: { speed } }]);
  return res.results[0]?.ok
    ? { ok: true, message: clockMessages.speedSet(speed) }
    : { ok: false, message: clockMessages.speedFailed(describeEngineError(res.results)) };
}

export async function setPaused(ctx: LiveContext, paused: boolean): Promise<ActionExecutionFeedback> {
  const snap = await ctx.client.getSnapshot();
  if (snap.paused === paused) {
    return { ok: true, message: clockMessages.alreadyPaused(paused) };
  }
  const res = await ctx.client.executeBatch([{ action: "pausetoggle", args: {} }]);
  return res.results[0]?.ok
    ? { ok: true, message: clockMessages.pauseSet(paused) }
    : { ok: false, message: clockMessages.pauseFailed(describeEngineError(res.results)) };
}

export async function setParkOpen(ctx: LiveContext, open: boolean): Promise<ActionExecutionFeedback> {
  const res = await ctx.client.executeBatch([
    {
      action: "parksetparameter",
      args: { parameter: open ? ParkParameter.OPEN : ParkParameter.CLOSE, value: 0 },
    },
  ]);
  return res.results[0]?.ok
    ? { ok: true, message: clockMessages.parkSet(open) }
    : {
        ok: false,
        message: clockMessages.parkFailed(open, describeEngineError(res.results)),
      };
}

/** Centre of a walkable path tile inside `zone` (world coordinates), or null. */
function findZonePathTile(grid: TileGrid, zone: ZoneSummary): { x: number; y: number; z: number } | null {
  const reachable = new Set(grid.getReachablePathTiles().map((p) => tileKey(p.x, p.y)));
  const x0 = Math.max(0, zone.centerX - 8);
  const y0 = Math.max(0, zone.centerY - 8);
  const x1 = Math.min(grid.width - 1, x0 + 15);
  const y1 = Math.min(grid.height - 1, y0 + 15);

  let best: { x: number; y: number; z: number; rank: number; distSq: number } | null = null;
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const t = grid.get(tx, ty);
      if (!t || !t.owned || !t.hasPath) continue;
      const isReachable = reachable.has(tileKey(tx, ty));
      const rank =
        isReachable && !t.pathIsQueue && t.pathSlopeDir === null
          ? 0
          : isReachable && !t.pathIsQueue
            ? 1
            : !t.pathIsQueue
              ? 2
              : 3;
      const dx = tx - zone.centerX;
      const dy = ty - zone.centerY;
      const distSq = dx * dx + dy * dy;
      if (!best || rank < best.rank || (rank === best.rank && distSq < best.distSq)) {
        best = {
          x: tileToWorld(tx) + TILE_SIZE / 2,
          y: tileToWorld(ty) + TILE_SIZE / 2,
          z: t.pathZ,
          rank,
          distSq,
        };
      }
    }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null;
}

/** Centre of the first water tile, in world coordinates. */
function findWaterTile(grid: TileGrid): { x: number; y: number; z: number } | null {
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (t && hasWater(t)) {
        return { x: tileToWorld(x) + TILE_SIZE / 2, y: tileToWorld(y) + TILE_SIZE / 2, z: t.waterHeight };
      }
    }
  }
  return null;
}
