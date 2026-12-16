import { staffCountError, type DirectorEngine } from "../engine.ts";
import { foodVouchers } from "../../world/food-vouchers.ts";
import { mechanicLandings, coveringMechanics, coversExit, mechanicHint } from "../../solver/ride-operations.ts";
import { rebalanceSummary } from "../sanitation.ts";
import { cleanLitter } from "./cleanup.ts";
import { markAction } from "../action-timing.ts";
import { moveStaff, paint, rectangle, rebalanceStaffPatrolZones, requestPatrols } from "./patrols.ts";
export { rebalanceStaffPatrolZones };
import { planHandymen, cleaningCoverage, cleaningGraph, zonePaths, connect } from "../../world/handyman.ts";
import {
  pointKey,
  AdCampaignType,
  ENTERTAINER_COSTUMES,
  ParkParameter,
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
  type StaffSummary,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import { hasWater, type TileGrid } from "../../world/tile-grid.ts";
import { computeZonePatrolBox } from "../../world/zones.ts";
import type {
  ActionExecutionFeedback,
  CrisisEvent,
  GuestActionKind,
  RideStatusChange,
} from "../engine.ts";
import {
  clockMessages,
  crisisMessages,
  financeMessages,
  guestMessages,
  rideMessages,
  staffMessages,
} from "../messages.ts";
import { kioskKey, RAIN_UMBRELLA_PRICE } from "../umbrella-prices.ts";
import { formatInspectReport } from "../presenter.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import { focusCamera } from "./camera-target.ts";
import type { LiveContext } from "./context.ts";

/**
 * Running the park: rides, staff, money, guests, crises and the game clock.
 * Each function is one thing Neuro (or the operator) asked for; what the
 * audience sees of it goes through `ctx.scenes`.
 */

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
    ? { ok: true, message: rideMessages.demolished(rideId) + (await requestPatrols(ctx)) }
    : { ok: false, message: rideMessages.demolishFailed(rideId, describeEngineError(res.results)) };
}

type StaffRequest = Parameters<DirectorEngine["manageStaff"]>[0];

export function manageStaff(
  ctx: LiveContext,
  opts: StaffRequest,
): Promise<ActionExecutionFeedback> {
  return ctx.scenes.scene("staff", () => changeStaff(ctx, opts));
}

async function changeStaff(
  ctx: LiveContext,
  opts: StaffRequest,
): Promise<ActionExecutionFeedback> {
  const count = opts.count ?? 1;
  const error = staffCountError(opts.action, count, opts.zoneId);
  if (error) return { ok: false, message: error };
  const before = opts.action === "hire_cleanup" || opts.zoneId !== undefined || !opts.action.startsWith("hire_") ? await ctx.client.getStaff() : [];
  const member = before.find((s) => s.id === opts.staffId);
  if (member?.staffType === "mechanic" && (opts.action === "clear_patrol" || opts.action === "auto_patrol")) {
    if (opts.action === "clear_patrol") {
      await paint(ctx, member, [], "roam");
      return { ok: true, message: "Mechanic #" + member.id + " now roams." };
    }
    await ctx.client.setStaffPatrolMode(member.id, "auto");
    return { ok: true, message: "Restored automatic mechanic patrol." + await rebalanceStaffPatrolZones(ctx, "mechanic") };
  }
  if (opts.action === "dispatch_mechanic") {
    const ride = (await ctx.client.getRides()).find(r => r.id === opts.rideId);
    if (!ride?.brokenDown) return { ok: false, message: "No confirmed breakdown for this ride." };
    const grid = await ctx.world.getGrid();
    const eligible = coveringMechanics(ride, before, grid);
    if (opts.staffId === undefined && eligible.length !== 1) {
      return { ok: false, message: "Ride #" + ride.id + ": " + mechanicHint(eligible) + "." };
    }
    const mechanic = opts.staffId === undefined ? eligible[0] : member;
    if (mechanic?.staffType !== "mechanic" || !(mechanic.orders & 2) || mechanic.x < 0)
      return { ok: false, message: "Select a placed mechanic with repair orders. " + mechanicHint(eligible) + "." };
    let covered = false;
    let attempted = false;
    for (const { exit } of ride.stations) {
      if (!exit) continue;
      if (!coversExit(mechanic, exit)) continue;
      covered = true;
      for (const [index, dest] of mechanicLandings(grid, exit).entries()) {
        if (index && mechanic.patrol?.length && !mechanic.patrol.some(p => p.x === dest.x && p.y === dest.y)) continue;
        // A failed placement cancels pickup. Re-read the worker before picking up again.
        const worker = attempted ? (await ctx.client.getStaff()).find(s => s.id === mechanic.id) : mechanic;
        if (!worker || !coversExit(worker, exit)) break;
        attempted = true;
        if (await moveStaff(ctx, worker, dest))
          return { ok: true, message: `Placed mechanic #${mechanic.id} by ${ride.name} exit. Check rides for repair progress.` };
      }
    }
    if (attempted) return { ok: false, message: "Exit path found, but mechanic placement failed. Check staff and retry." };
    if (!covered && ride.stations.some(s => s.exit))
      return { ok: false, message: "Exit outside patrol. Select a covering mechanic or use clear_patrol." };
    return { ok: false, message: "No connected exit path. Inspect station access with service_ride." };
  }
  if (opts.action === "fire") {
    if (opts.staffId === undefined) {
      return { ok: false, message: staffMessages.fireNeedsId() };
    }
    const res = await ctx.scenes.act([{ action: "stafffire", args: { id: opts.staffId } }]);
    if (res.results[0]?.ok) {
      const warning = member ? await rebalanceStaffPatrolZones(ctx, member.staffType) : "";
      return { ok: true, message: staffMessages.fired(opts.staffId) + warning };
    }
    return {
      ok: false,
      message: staffMessages.fireFailed(opts.staffId, describeEngineError(res.results)),
    };
  }

  let targetZone: ZoneSummary | undefined;

  if (opts.zoneId !== undefined) {
    const zones = opts.world?.analysis.zones ?? [];
    targetZone = zones.find((z) => z.id === opts.zoneId);
    if (!targetZone) {
      return { ok: false, message: staffMessages.unknownZone(opts.zoneId) };
    }
  }

  if (opts.action === "clean_litter" || opts.action === "hire_cleanup") {
    return cleanLitter(ctx, before, opts.action === "hire_cleanup", opts.staffId, targetZone);
  }
  if (opts.action === "rebalance_cleaners") {
    if (opts.staffId !== undefined || opts.zoneId !== undefined)
      return { ok: false, message: "Rebalance takes no staff_id or zone_id." };
    if (!before.some(s => s.staffType === "handyman" && (!s.patrolMode || s.patrolMode === "auto")))
      return { ok: false, message: "No automatic handymen. Use auto_patrol with staff_id first." };
    const warning = await rebalanceStaffPatrolZones(ctx, "handyman");
    const summary = rebalanceSummary(before, await ctx.client.getStaff());
    return { ok: !warning, message: summary + warning };
  }
  const graph =
    targetZone && (opts.action === "hire_handyman" || opts.action.endsWith("_patrol"))
      ? cleaningGraph(await ctx.world.getGrid(), opts.world?.rides ?? [], opts.world?.guests)
      : undefined;
  let paths = targetZone && graph ? zonePaths(graph, targetZone) : [];
  if (graph && !paths.length) return { ok: false, message: "Zone has no reachable park paths." };

  if (opts.action === "preview_patrol") {
    if (!graph || member?.staffType !== "handyman") return { ok: false, message: "Choose a handyman and zone." };
    const proposed = before.map(s => s === member ? { ...s, patrolMode: "manual" as const, patrol: paths } : s);
    const plans = planHandymen(graph, proposed);
    const projected = proposed.map(s => ({ ...s, patrol: plans.get(s.id) ?? s.patrol }));
    const coverage = cleaningCoverage(graph, projected, []);
    const changes = [...plans].map(([id, route]) => {
      const prev = before.find(s => s.id === id)?.patrol?.length ?? 0;
      return `#${id} from ${prev} to ${route.length} tiles`;
    });
    return { ok: true, message: `Preview only. Pin #${member.id} to ${paths.length} tiles. ${coverage.covered}/${coverage.total} covered${coverage.overlap ? `, ${coverage.overlap} shared` : ""}. ` + changes.join(", ") };
  }
  if (
    opts.action === "assign_patrol" ||
    opts.action === "expand_patrol" ||
    opts.action === "clear_patrol" ||
    opts.action === "auto_patrol"
  ) {
    if (!member || member.staffType !== "handyman") return { ok: false, message: "Choose a handyman by staff_id." };
    const mode = opts.action === "clear_patrol" ? "roam" : opts.action === "auto_patrol" ? "auto" : "manual";
    if ((mode === "manual") !== !!targetZone)
      return { ok: false, message: "Assign and expand require a zone. Clear and auto take no zone." };
    if (opts.action === "expand_patrol" && graph) {
      const prev = (member.patrol ?? []).flatMap((p) => graph.get(pointKey(p)) ?? []);
      const joined = prev.length ? connect(graph, prev, paths) : paths;
      if (!joined) return { ok: false, message: "No walking route connects these patrols." };
      paths = joined;
    }
    try {
      if (mode === "auto") {
        await ctx.client.setStaffPatrolMode(member.id, mode);
      } else await paint(ctx, member, paths, mode);
      const warning = await rebalanceStaffPatrolZones(ctx, "handyman");
      if (mode === "auto") {
        const automatic: typeof before = before.map(s => s.id === member.id ? { ...s, patrolMode: mode } : s);
        const summary = rebalanceSummary(automatic, await ctx.client.getStaff());
        return { ok: !warning, message: `Handyman #${member.id} patrol auto. ${summary}` + warning };
      }
      return {
        ok: !warning,
        message:
          "Handyman #" +
          member.id +
          " patrol " +
          mode +
          (paths.length ? " (" + paths.length + " tiles)" : "") +
          "." +
          warning,
      };
    } catch (err) {
      return { ok: false, message: "Patrol change incomplete. " + String(err) };
    }
  }
  if (opts.action === "hire_handyman" && !targetZone && !cleaningGraph(await ctx.world.getGrid(), []).size) {
    return { ok: false, message: "Build an accessible path before hiring a handyman." };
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

  // Each call still goes through the staff window. Delay the expensive
  // patrol update until the roster is final, including after a partial hire.
  const res = await ctx.scenes.act(Array.from({ length: count }, () => ({
    action: "staffhire",
    args: { autoPosition: true, staffType: spec.type, costumeIndex, staffOrders: spec.orders },
  })), true);
  if (!res.results[0]?.ok) {
    return { ok: false, message: staffMessages.hireFailed(spec.label, describeEngineError(res.results)) };
  }

  if (res.completedCount === count) markAction("confirmed");
  if (count > 1) {
    const hired = res.completedCount;
    const warning = await rebalanceStaffPatrolZones(ctx, "handyman");
    const complete = hired === count;
    const message = complete ? `Hired ${hired} handymen.` :
      `Hired ${hired} of ${count} handymen. Stopped: ${describeEngineError(res.results)}.`;
    return { ok: complete, message: message + (warning || " Automatic patrols updated.") };
  }

  const role = opts.action.replace("hire_", "") as StaffSummary["staffType"];
  if (targetZone) {
    try {
      const peep = res.results[0].data?.peep;
      const added = (await ctx.client.getStaff()).filter(
        (s) => s.staffType === role && !before.some((b) => b.id === s.id),
      );
      const hired = added.find((s) => s.id === peep) ?? (added.length === 1 ? added[0] : undefined);
      if (!hired) throw new Error("Could not identify new hire.");
      const points =
        role === "handyman" ? paths : rectangle(computeZonePatrolBox(await ctx.world.getGrid(), targetZone));
      await paint(ctx, hired, points, "manual");
      return {
        ok: true,
        message: staffMessages.hiredInZone(spec.label, targetZone.name) + (await rebalanceStaffPatrolZones(ctx, role)),
      };
    } catch (err) {
      return { ok: true, message: staffMessages.hired(spec.label, false) + " Patrol incomplete. " + String(err) };
    }
  }
  const automatic = role === "handyman" || role === "mechanic";
  const warning = automatic ? await rebalanceStaffPatrolZones(ctx, role) : "";
  return { ok: true, message: staffMessages.hired(spec.label, automatic && !warning) + warning };
}

export async function manageFinances(
  ctx: LiveContext,
  opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    campaignWeeks?: number;
    researchFunding?: number;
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
  if (opts.researchFocus || opts.researchFunding !== undefined) {
    // Preserve the player's category mix when adjusting only the budget.
    const categories = ["transport", "gentle", "rollercoaster", "thrill", "water", "shop", "scenery"];
    const priorities = opts.researchFocus ? ResearchCategoryBit[opts.researchFocus]
      : (await ctx.client.getResearch()).priorities.reduce((mask, name) => {
          const bit = categories.indexOf(name);
          return bit < 0 ? mask : mask | (1 << bit);
        }, 0);
    calls.push({
      action: "parksetresearchfunding",
      args: { priorities, fundingAmount: opts.researchFunding ?? RESEARCH_FUNDING_NORMAL },
    });
  }
  if (opts.adCampaign) {
    let item = 0;
    if (opts.adCampaign === "food_voucher") {
      const { stalls } = foodVouchers(await ctx.client.getRides(), (await ctx.client.getObjects("ride")).objects);
      const product = opts.rideId === undefined ? undefined : stalls.get(opts.rideId);
      if (product === undefined)
        return { ok: false, message: "For food_voucher use ride_id of an open food or drink stall. Inspect rides." };
      item = product;
    } else if (opts.adCampaign === "ride_voucher" || opts.adCampaign === "ride_ads") {
      if (opts.rideId === undefined) return { ok: false, message: "Choose a ride for this campaign." };
      item = opts.rideId;
    }
    calls.push({
      action: "parkmarketing",
      args: {
        type: AdCampaignType[opts.adCampaign],
        item,
        duration: opts.campaignWeeks ?? AD_CAMPAIGN_WEEKS,
      },
    });
  }

  if (calls.length === 0) {
    return { ok: false, message: financeMessages.nothingToChange() };
  }
  const res = await ctx.scenes.scene("finances", () => ctx.scenes.act(calls, false));
  const failed = calls.flatMap((call, i) => {
    const result = res.results[i];
    return result?.ok ? [] : [call.action + " " + (result ? describeEngineError([result]) : "not executed")];
  });
  return failed.length
    ? { ok: false, message: financeMessages.updateFailed(failed.join(", ") + ". Check finances before retrying successful changes.") }
    : { ok: true, message: financeMessages.updated() };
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
  if (crisis.kind === "rain" || crisis.kind === "rain_ended") {
    if (choice === 2) return { ok: true, message: "Kept current umbrella prices." };
    const raising = crisis.kind === "rain";
    const calls: EngineActionCall[] = [];
    for (const ride of world.rides) {
      if (ride.type !== RideType.INFORMATION_KIOSK) continue;
      const current = ride.price[1];
      if (current === undefined) continue;
      let price = RAIN_UMBRELLA_PRICE;
      if (raising) {
        if (current >= price) continue;
      } else {
        const previous = crisis.previousUmbrellaPrices?.get(kioskKey(ride));
        if (previous === undefined || current !== RAIN_UMBRELLA_PRICE) continue;
        const target = choice === 1 ? previous : crisis.umbrellaPriceTenths;
        if (target === undefined) return { ok: false, message: "Missing umbrella price." };
        price = target;
      }
      calls.push({ action: "ridesetprice", args: { ride: ride.id, price, isPrimaryPrice: false } });
    }
    if (!calls.length) {
      const hasKiosks = world.rides.some(ride => ride.type === RideType.INFORMATION_KIOSK);
      return { ok: true, message: hasKiosks ? "No kiosk umbrella prices need changing." : crisisMessages.noKiosks() };
    }
    const res = await ctx.scenes.scene("umbrella prices", () => ctx.scenes.act(calls, false));
    if (res.completedCount !== calls.length) {
      return { ok: false, message: `Updated umbrella prices at ${res.completedCount} of ${calls.length} kiosks.` };
    }
    return {
      ok: true,
      message: raising
        ? crisisMessages.umbrellasRaised(RAIN_UMBRELLA_PRICE, calls.length)
        : crisisMessages.umbrellasAfterRain(crisis.umbrellaPriceTenths, calls.length),
    };
  }
  if (crisis.kind === "ride_breakdown") {
    if (choice === 1) {
      const ride = world.rides.find(r => r.id === crisis.rideId);
      // Timeouts can fire long after the breakdown. Never hire repeatedly
      // when the game can already dispatch someone to the exit.
      const mechanic = ride && coveringMechanics(ride, world.staff)[0];
      const hired = !ride?.brokenDown ? {ok:true,message:"No active breakdown. No hire."}
        : !ride.stations.some(s => s.exit) ? {ok:true,message:"Check station exit access before hiring."}
        : mechanic ? {ok:true,message:"Existing repair coverage from mechanic #"+mechanic.id+". Check progress in rides."}
        : await manageStaff(ctx, { action: "hire_mechanic" });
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
  if (crisis.kind === "low_rating" && choice === 2) {
    return { ok: true, message: formatInspectReport("guests", world) };
  }
  if (crisis.kind === "low_rating" && choice === 1 && crisis.offerHandyman) {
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

export async function setPaused(ctx: LiveContext, paused: boolean): Promise<ActionExecutionFeedback & { changed: boolean }> {
  const snap = await ctx.client.getSnapshot();
  if (snap.paused === paused) {
    return { ok: true, changed: false, message: clockMessages.alreadyPaused(paused) };
  }
  const res = await ctx.client.executeBatch([{ action: "pausetoggle", args: {} }]);
  return res.results[0]?.ok
    ? { ok: true, changed: true, message: clockMessages.pauseSet(paused) }
    : { ok: false, changed: false, message: clockMessages.pauseFailed(describeEngineError(res.results)) };
}

export async function setParkOpen(ctx: LiveContext, open: boolean): Promise<ActionExecutionFeedback> {
  const res = await ctx.scenes.act([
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
