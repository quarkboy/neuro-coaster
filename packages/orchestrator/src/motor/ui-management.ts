import { dragPatrol, patrolBrushes, patrolTarget } from "./patrol-strokes.ts";
import {
  PeepPickupType,
  RideModifyType,
  RideStatus,
  StaffType,
  TILE_SIZE,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type GuestsSummary,
  type MotorActionEntry,
  type MotorWindowKind,
  type ParkSnapshot,
  type ResearchSummary,
  type RideSummary,
  type StaffSummary,
} from "@neuro-coaster/protocol";
import { MOTOR_TIMING } from "./trajectories.ts";
import type { RideInspectPage } from "../stage/stage.ts";
import { finiteNumber as num, MAX_SPINNER_CLICKS, resultOf, UiFlowError, type FlowOutcome, type UiOperator } from "./ui-operator.ts";

/** The game state and the direct route the flows fall back on; `IpcClient` in a live session. */
export interface ManagementLink {
  getRides(): Promise<RideSummary[]>;
  getStaff(): Promise<StaffSummary[]>;
  getSnapshot(): Promise<ParkSnapshot>;
  getResearch(): Promise<ResearchSummary>;
  getGuestsSummary(): Promise<GuestsSummary>;
  executeBatch(calls: EngineActionCall[], stopOnError?: boolean): Promise<ExecuteBatchResult>;
}

/** Pages of the windows the flows visit. */
const RIDE_PAGE_MAIN = 0;
const RIDE_PAGE_COLOUR = 4;
const RIDE_PAGE_MEASUREMENTS = 6;
const RIDE_PAGE_INCOME = 8;

const RIDE_INSPECT_PAGE: Record<RideInspectPage, number> = {
  main: RIDE_PAGE_MAIN,
  colour: RIDE_PAGE_COLOUR,
  measurements: RIDE_PAGE_MEASUREMENTS,
};
const STAFF_PAGE_OVERVIEW = 0;
const STAFF_PAGE_ORDERS = 1;
const FINANCES_PAGE_SUMMARY = 0;
const FINANCES_PAGE_MARKETING = 4;
const RESEARCH_PAGE_FUNDING = 1;
const PARK_PAGE_PRICE = 3;
const GUEST_PAGE_OVERVIEW = 0;

/** Tab of the staff list for each kind of staff, which is also the game's own numbering. */
const STAFF_TAB: Record<StaffSummary["staffType"], number> = {
  handyman: StaffType.HANDYMAN,
  mechanic: StaffType.MECHANIC,
  security: StaffType.SECURITY,
  entertainer: StaffType.ENTERTAINER,
};

/** Tabs of the rides list a ride may be on. */
const RIDE_LIST_TABS = 3;

const STATUS_LIGHT: Record<number, string> = {
  [RideStatus.CLOSED]: "close_light",
  [RideStatus.OPEN]: "open_light",
  [RideStatus.TESTING]: "test_light",
};

/** Research priority checkboxes, by bit. */
const PRIORITY_KEYS = [
  "priority_transport",
  "priority_gentle",
  "priority_roller_coasters",
  "priority_thrill",
  "priority_water",
  "priority_shops",
  "priority_scenery",
] as const;

/** What the game's New Campaign window starts at. */
const CAMPAIGN_DEFAULT_WEEKS = 2;

/** How long the patrol areas stay lit, at speed 1. */
const PATROL_SHOW_MS = 1600;

/** Dollars as the game's prompt expects them, from tenths of a dollar. */
export function moneyText(tenths: number): string {
  return (tenths / 10).toFixed(2);
}

function argEquals(entry: MotorActionEntry, name: string, value: unknown): boolean {
  const got = entry.args[name];
  if (typeof value === "boolean") return Boolean(got) === value;
  return got === value || (num(got) !== undefined && num(got) === num(value));
}

interface SpinOptions {
  kind: MotorWindowKind;
  number: number | undefined;
  /** Key of the value field; its arrows are `up` and `down`. */
  value: string;
  up: string;
  down: string;
  action: string;
  /** Name of the action argument that carries the value. */
  arg: string;
  current: number;
  target: number;
  /** What one arrow click changes the value by. */
  step: number;
  /** Clicking the value opens a prompt to type one in. */
  typable: boolean;
  matches?: (entry: MotorActionEntry) => boolean;
}

/**
 * The management actions carried out the way a player would: through the
 * ride, staff, finances, research, park and guest windows, with real clicks.
 *
 * `perform` takes the exact calls `LiveDirectorEngine` would otherwise run
 * directly and returns results of the same shape. A call with a flow is
 * clicked through and its outcome read from the game's action log; a call
 * without one, or one whose flow the windows did not go along with, is run
 * directly, so the caller cannot tell the difference except by watching.
 * Windows stay open between calls; `settle` closes them when the scene ends.
 */
export class UiManagement {
  private readonly operator: UiOperator;
  private readonly link: ManagementLink;
  private readonly note: (message: string) => void;

  constructor(operator: UiOperator, link: ManagementLink, note: (message: string) => void = () => {}) {
    this.operator = operator;
    this.link = link;
    this.note = note;
  }

  /** Whether any call would be clicked through right now. */
  get active(): boolean {
    return this.operator.usable;
  }

  /** Runs the calls in order, by clicking where there is a flow. Same contract as `execute_batch`. */
  async perform(calls: EngineActionCall[], stopOnError: boolean, signal?: AbortSignal, progress?: (detail: string) => void): Promise<ExecuteBatchResult> {
    const results: EngineActionResult[] = [];
    let direct: EngineActionCall[] = [];
    let patrolChanged = false;

    /** Runs the calls waiting for the direct route. False when the batch has to stop. */
    const flush = async (): Promise<boolean> => {
      if (direct.length === 0) return true;
      const batch = direct;
      direct = [];
      const painted = this.operator.usable && batch[0].action === "staffsetpatrolarea"
        ? await this.paintPatrol(batch, signal, progress)
        : null;
      const res = painted ?? await this.link.executeBatch(batch, stopOnError);
      results.push(...res.results);
      if (!painted && batch.some((call, i) => call.action === "staffsetpatrolarea" && res.results[i]?.ok)) patrolChanged = true;
      return !(stopOnError && (res.results.length < batch.length || res.results.some((r) => !r.ok)));
    };

    try {
      for (let i = 0; i < calls.length; i++) {
        signal?.throwIfAborted();
        const call = calls[i]!;
        const next = calls[i + 1];
        // A patrol gesture must stay on one staff member, separate from other actions.
        const prev = direct.at(-1);
        if (prev && this.operator.usable &&
            (call.action === "staffsetpatrolarea" || prev.action === "staffsetpatrolarea") &&
            (call.action !== prev.action || call.args.id !== prev.args.id)) {
          if (!(await flush())) return finish(results);
        }
        if (
          this.operator.usable &&
          next &&
          call.action === "peeppickup" &&
          next.action === "peeppickup" &&
          num(call.args.type) === PeepPickupType.PICKUP &&
          num(next.args.type) === PeepPickupType.PLACE &&
          num(call.args.id) !== undefined &&
          num(call.args.id) === num(next.args.id)
        ) {
          if (!(await flush())) return finish(results);
          const pairOutcome = await this.runPairFlow(call, next, signal);
          if (pairOutcome) {
            results.push(...pairOutcome);
            i++;
            if (stopOnError && pairOutcome.some((r) => !r.ok)) return finish(results);
            continue;
          }
        }
        const flow = this.operator.usable ? this.flowFor(call) : null;
        if (!flow || !(await this.worthShowing(call))) {
          direct.push(call);
          continue;
        }
        if (!(await flush())) return finish(results);
        const outcome = await this.runFlow(call, flow, signal);
        if (outcome) {
          results.push(outcome);
          if (!outcome.ok && stopOnError) return finish(results);
        } else {
          direct.push(call);
        }
      }
      await flush();
      if (patrolChanged && this.operator.usable) await this.showPatrolAreas(signal);
      return finish(results);
    } catch (err) {
      // An abort: leave nothing on screen that a later scene would trip over.
      await this.operator.dropEverything();
      throw err;
    }
  }

  /** Closes the windows the flows left open. */
  settle(signal?: AbortSignal): Promise<void> {
    if (!this.operator.hasOpenWindows) return Promise.resolve();
    return this.operator.engine.run((s) => this.operator.settle(s), signal).catch(() => this.operator.dropEverything());
  }

  /** Opens the ride window onto a chosen inspection tab for viewers; returns false on UI fallback. */
  async inspectRideWindow(
    rideId: number,
    page: RideInspectPage = "measurements",
    holdMs = 1400,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!this.active) return false;
    try {
      await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        if (await this.operator.inspect("ride_construction")) {
          await this.operator.close("ride_construction", undefined, s);
        }
        await this.openRide(rideId, s);
        await this.operator.selectTab("ride", rideId, RIDE_INSPECT_PAGE[page], s);
        if (holdMs > 0) {
          await this.operator.engine.wait(holdMs, s);
        }
      }, signal);
      return true;
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`inspectRide(#${rideId}): skipped window (${err.message}).`);
      return false;
    }
  }

  private async runFlow(
    call: EngineActionCall,
    flow: (call: EngineActionCall, signal: AbortSignal) => Promise<FlowOutcome>,
    signal?: AbortSignal,
  ): Promise<FlowOutcome> {
    try {
      return await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        return flow.call(this, call, s);
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`${call.action}: not done through the game's windows (${err.message}); done directly.`);
      return null;
    }
  }

  private flowFor(call: EngineActionCall): ((call: EngineActionCall, signal: AbortSignal) => Promise<FlowOutcome>) | null {
    switch (call.action) {
      case "ridesetname":
        return this.renameRide;
      case "ridesetprice":
        return this.setRidePrice;
      case "ridesetstatus":
        return this.setRideStatus;
      case "ridedemolish":
        return call.args.modifyType === RideModifyType.DEMOLISH ? this.demolishRide : null;
      case "staffhire":
        return this.hireStaff;
      case "stafffire":
        return this.fireStaff;
      case "staffsetorders":
        return this.setStaffOrders;
      case "parksetloan":
        return this.setLoan;
      case "parksetentrancefee":
        return this.setEntranceFee;
      case "parksetresearchfunding":
        return this.setResearch;
      case "parkmarketing":
        return this.startCampaign;
      case "guestsetname":
        return this.renameGuest;
      default:
        return null;
    }
  }

  /** A call that would change nothing is not worth a window; it goes the direct way. */
  private async worthShowing(call: EngineActionCall): Promise<boolean> {
    if (call.action !== "staffsetorders") return true;
    const id = num(call.args.id);
    const member = (await this.link.getStaff()).find((s) => s.id === id);
    return !!member && member.orders !== num(call.args.staffOrders);
  }

  // --- Rides ---------------------------------------------------------------

  /**
   * Gets a ride's window open the way a player would: by clicking the ride
   * in the park, or failing that its row in the Rides list.
   */
  private async openRide(rideId: number, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    // Noted before it opens, so a flow cut short still gets it closed.
    op.adopt("ride", rideId);
    if (await op.inspect("ride", rideId)) return;
    const isOpen = (): Promise<boolean> => op.inspect("ride", rideId).then((w) => w !== null);

    const ride = (await this.link.getRides()).find((r) => r.id === rideId);
    if (!ride) throw new UiFlowError(`ride #${rideId} is not in the park`);
    const station = ride.stations[0];
    // With a tool armed a click in the park would use the tool.
    if (station && !(await op.engine.uiState())?.tool) {
      const spot = await op.findInWorld(station, (p) => p.type === "ride" && p.ride === rideId && p.ghost !== true, signal);
      if (spot) {
        await op.clickAt(spot, signal);
        if (await op.engine.waitFor(isOpen, 1200, signal)) return;
      }
    }

    await op.openFromToolbar("rides", "ride_list", signal);
    for (let tab = 0; tab < RIDE_LIST_TABS; tab++) {
      await op.selectTab("ride_list", undefined, tab, signal);
      const row = await op.engine.locate({ kind: "ride_list", id: rideId });
      if (!row || row.index < 0) continue;
      await op.clickListRow({ kind: "ride_list", id: rideId }, signal);
      if (await op.engine.waitFor(isOpen, 1500, signal)) return;
    }
    if (!(await op.engine.openWindow({ kind: "ride", id: rideId }))) {
      throw new UiFlowError(`the window of ride #${rideId} did not open`);
    }
  }

  private async renameRide(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const ride = num(call.args.ride);
    const name = call.args.name;
    if (ride === undefined || typeof name !== "string") return null;
    await this.openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    const mark = await op.engine.actionMark();
    await op.click("ride", ride, "rename", signal);
    await op.typeAndConfirm(name, signal);
    const entry = await op.awaitAction(mark, "ridesetname", signal, (e) => argEquals(e, "ride", ride));
    return entry && (!entry.ok || entry.args.name === name) ? resultOf(entry) : null;
  }

  /** The caller already owns the mouse and the current motor operation. */
  async buildSetting(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    if (call.action === "ridesetprice") return this.setRidePrice(call, signal);
    if (call.action === "ridesetname") return this.renameRide(call, signal);
    if (call.action === "ridesetstatus") return this.setRideStatus(call, signal);
    return null;
  }

  private async setRidePrice(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const ride = num(call.args.ride);
    const target = num(call.args.price);
    if (ride === undefined || target === undefined) return null;
    const primary = call.args.isPrimaryPrice !== false;
    const current = (await this.link.getRides()).find((r) => r.id === ride)?.price[primary ? 0 : 1];
    if (current === undefined) return null;

    await this.openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_INCOME, signal);
    const key = primary ? "primary_price" : "secondary_price";
    return this.spinTo(
      {
        kind: "ride",
        number: ride,
        value: key,
        up: `${key}_increase`,
        down: `${key}_decrease`,
        action: "ridesetprice",
        arg: "price",
        current,
        target,
        step: 1,
        typable: true,
        matches: (e) => argEquals(e, "ride", ride) && argEquals(e, "isPrimaryPrice", primary),
      },
      signal,
    );
  }

  private async setRideStatus(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const ride = num(call.args.ride);
    const status = num(call.args.status);
    const light = status === undefined ? undefined : STATUS_LIGHT[status];
    if (ride === undefined || !light) return null;
    await this.openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    if (!(await op.clickable("ride", ride, light))) {
      // The default theme has one status dropdown. Open is always last,
      // regardless of whether the ride can be simulated or tested.
      if (status !== RideStatus.OPEN || !(await op.clickable("ride", ride, "open"))) return null;
      const mark = await op.engine.actionMark();
      if (!(await op.chooseFromDropdown("ride", ride, "open", "last", signal))) return null;
      const entry = await op.awaitAction(mark, "ridesetstatus", signal, e => argEquals(e, "ride", ride));
      return entry && argEquals(entry, "status", status) ? resultOf(entry) : null;
    }
    const entry = await op.clickForAction("ride", ride, light, "ridesetstatus", signal, (e) => argEquals(e, "ride", ride));
    return entry && (!entry.ok || argEquals(entry, "status", status)) ? resultOf(entry) : null;
  }

  private async demolishRide(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const ride = num(call.args.ride);
    if (ride === undefined) return null;
    await this.openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    await op.click("ride", ride, "demolish", signal);
    await op.need("the demolish prompt opening", () => op.inspect("ride_prompt"), signal);
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("ride_prompt", undefined, "confirm", "ridedemolish", signal, (e) => argEquals(e, "ride", ride));
    if (!entry) return null;
    // The game closes a demolished ride's window by itself.
    if (entry.ok) await op.engine.waitFor(async () => !(await op.inspect("ride", ride)), 800, signal);
    return resultOf(entry);
  }

  // --- Staff ---------------------------------------------------------------

  private async hireStaff(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const staffType = num(call.args.staffType);
    if (staffType === undefined || staffType < 0 || staffType > 3) return null;
    await op.openFromToolbar("staff", "staff_list", signal);
    await op.selectTab("staff_list", undefined, staffType, signal);
    const before = new Set((await this.link.getStaff()).map(s => s.id));
    let entry: MotorActionEntry | null = null;
    try {
      entry = await op.clickForAction("staff_list", undefined, "hire", "staffhire", signal,
        e => argEquals(e, "staffType", staffType));
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
    }
    if (entry && !entry.ok) return resultOf(entry);

    // A lost action notification is not proof that the click failed. Replaying a
    // successful hire would leave a second employee on the payroll.
    const added = (await this.link.getStaff()).filter(s => STAFF_TAB[s.staffType] === staffType && !before.has(s.id));
    if (!entry && !added.length) return null;
    const member = entry?.peep !== undefined ? added.find(s => s.id === entry.peep) : added.length === 1 ? added[0] : undefined;
    if (!member) {
      this.note("Unable to identify the new employee. Skipping order changes.");
      return entry ? resultOf(entry) : { ok: false, error: 1, cost: 0, errorMessage: "Ambiguous staff hire." };
    }
    const { id, orders } = member;
    op.adopt("staff", id);
    const wanted = num(call.args.staffOrders);
    if (wanted !== undefined && orders !== wanted) {
      try {
        await op.need("new staff window", () => op.inspect("staff", id), signal);
        await this.tickOrders(id, orders, wanted, signal);
      } catch (err) {
        if (!(err instanceof UiFlowError)) throw err;
        signal.throwIfAborted();
        const res = await this.link.executeBatch([{action:"staffsetorders",args:{id,staffOrders:wanted}}],true);
        this.note(res.results[0]?.ok ? `Set orders for #${id} directly.` : `Hired #${id}, but could not set orders.`);
      }
    }
    return { ok: true, error: 0, cost: entry?.cost ?? 0, data: { peep: id } };
  }

  /** Gets a member of staff's window open: from the staff list, as a player finds them. */
  private async openStaff(id: number, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    op.adopt("staff", id);
    if (await op.inspect("staff", id)) return;
    const member = (await this.link.getStaff()).find((s) => s.id === id);
    if (!member) throw new UiFlowError(`staff #${id} is not in the park`);
    await op.openFromToolbar("staff", "staff_list", signal);
    await op.selectTab("staff_list", undefined, STAFF_TAB[member.staffType], signal);
    const list = await op.inspect("staff_list");
    if (list?.widgets?.quick_fire?.isPressed) {
      // A row click would fire them on the spot.
      await op.setChecked("staff_list", undefined, "quick_fire", false, signal);
    }
    await op.clickListRow({ kind: "staff_list", id }, signal);
    await op.need(`the window of staff #${id} opening`, () => op.inspect("staff", id), signal);
  }

  private async fireStaff(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const id = num(call.args.id);
    if (id === undefined) return null;
    await this.openStaff(id, signal);
    await op.selectTab("staff", id, STAFF_PAGE_OVERVIEW, signal);
    await op.click("staff", id, "fire", signal);
    await op.need("the fire prompt opening", () => op.inspect("staff_fire_prompt"), signal);
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("staff_fire_prompt", undefined, "confirm", "stafffire", signal, (e) => argEquals(e, "id", id));
    if (!entry) return null;
    if (entry.ok) await op.engine.waitFor(async () => !(await op.inspect("staff", id)), 800, signal);
    return resultOf(entry);
  }

  private async setStaffOrders(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.id);
    const wanted = num(call.args.staffOrders);
    if (id === undefined || wanted === undefined) return null;
    const member = (await this.link.getStaff()).find((s) => s.id === id);
    if (!member) return null;
    await this.openStaff(id, signal);
    const entry = await this.tickOrders(id, member.orders, wanted, signal);
    return entry ? resultOf(entry) : null;
  }

  /** Ticks and clears order checkboxes until the member has `wanted`. Returns the last action, if any ran. */
  private async tickOrders(id: number, current: number, wanted: number, signal: AbortSignal): Promise<MotorActionEntry | null> {
    const op = this.operator;
    await op.selectTab("staff", id, STAFF_PAGE_ORDERS, signal);
    let orders = current;
    let last: MotorActionEntry | null = null;
    for (let bit = 0; bit < 4; bit++) {
      const mask = 1 << bit;
      if ((orders & mask) === (wanted & mask)) continue;
      const key = `checkbox_${bit + 1}`;
      if (!(await op.clickable("staff", id, key))) throw new UiFlowError(`order ${bit + 1} cannot be changed for staff #${id}`);
      const entry = await op.clickForAction("staff", id, key, "staffsetorders", signal, (e) => argEquals(e, "id", id));
      if (!entry || !entry.ok) throw new UiFlowError(`order ${bit + 1} did not change for staff #${id}`);
      orders = num(entry.args.staffOrders) ?? orders ^ mask;
      last = entry;
    }
    if (orders !== wanted) throw new UiFlowError(`staff #${id} ended up with orders ${orders}, not ${wanted}`);
    return last;
  }

  /** The first tile pressed determines set/unset. Re-read before any corrective strokes. */
  private async paintPatrol(batch: EngineActionCall[], signal?: AbortSignal, progress?: (detail: string) => void) {
    const op = this.operator;
    const id = num(batch[0]?.args.id);
    if (id === undefined) return null;
    const member = (await this.link.getStaff()).find(s => s.id === id);
    if (!member?.patrol) return null;
    const initial = member.patrol;
    const target = patrolTarget(initial, batch);
    let started = false;
    try {
      return await op.engine.run(async s => {
        await op.prepare(s);
        await this.openStaff(id, s);
        await op.selectTab("staff", id, STAFF_PAGE_OVERVIEW, s);
        if (!(await op.clickable("staff", id, "patrol"))) return null;
        if (!(await op.chooseFromDropdown("staff", id, "patrol", { index: 0 }, s))) return null;
        try {
          await op.need("patrol tool", async () => (await op.engine.uiState())?.patrolStaffId === id, s);
          started = true;
          // An older plugin can reject the new window kind before the
          // game even inspects it. It still supports single-tile drags.
          const canResize = await op.clickable("patrol_area", undefined, "size_increase").catch(error => {
            if (String(error).includes("Unknown window kind 'patrol_area'")) return false;
            throw error;
          });
          const maxSize = canResize ? 16 : 1;
          let strokes = patrolBrushes(initial, target, maxSize);
          let activeSize = (await op.engine.uiState())?.land?.size ?? 1;
          for (let pass = 0; strokes.length && pass < 3; pass++) {
            for (const [index, { size, stroke }] of strokes.entries()) {
              const checkpoint = () => progress?.(`Painting #${id}, stroke ${index+1}/${strokes.length}, pass ${pass+1}.`);
              checkpoint();
              if (activeSize !== size) {
                await op.engine.setPlacement(null);
                if (!(await op.setToolSize("patrol_area", size, s))) throw new UiFlowError("Cannot resize patrol brush");
                activeSize = size;
              }
              await dragPatrol(op.engine, id, stroke, s, size, checkpoint);
            }
            const actual = (await this.link.getStaff()).find(worker => worker.id === id)?.patrol;
            if (!actual) throw new UiFlowError("Staff disappeared during painting");
            strokes = patrolBrushes(actual, target, 1);
          }
          if (strokes.length) throw new UiFlowError("Patrol tiles did not match after painting");
          return finish(batch.map(() => ({ok:true,error:0,cost:0})));
        } finally {
          await op.engine.setPlacement(null);
          if ((await op.engine.uiState())?.tool) {
            await op.chooseFromDropdown("staff", id, "patrol", { index: 0 }, s).catch(() => false);
          }
        }
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      if (started) throw err;
      this.note("Patrol tool unavailable. " + err.message);
      return null;
    }
  }

  /** Lights up the patrol areas for a moment, so a reassignment can be seen. Never fails the batch. */
  private async showPatrolAreas(signal?: AbortSignal): Promise<void> {
    const op = this.operator;
    try {
      await op.engine.run(async (s) => {
        await op.prepare(s);
        await op.openFromToolbar("staff", "staff_list", s);
        await op.selectTab("staff_list", undefined, STAFF_TAB.handyman, s);
        if (!(await op.clickable("staff_list", undefined, "show_patrol_area"))) return;
        await op.click("staff_list", undefined, "show_patrol_area", s);
        try {
          await op.engine.wait(PATROL_SHOW_MS, s);
        } finally {
          // Its tool would otherwise swallow the next click in the park.
          if ((await op.engine.uiState().catch(() => null))?.tool?.key === "show_patrol_area") {
            await op.choreographer.clickWidget("staff_list", undefined, "show_patrol_area", {}).catch(() => false);
          }
        }
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
    }
  }

  // --- Money ---------------------------------------------------------------

  private async setLoan(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const target = num(call.args.value);
    if (target === undefined) return null;
    const current = (await this.link.getSnapshot()).bankLoan;
    await op.openFromToolbar("finances", "finances", signal);
    await op.selectTab("finances", undefined, FINANCES_PAGE_SUMMARY, signal);
    return this.spinTo(
      {
        kind: "finances",
        number: undefined,
        value: "loan",
        up: "loan_increase",
        down: "loan_decrease",
        action: "parksetloan",
        arg: "value",
        current,
        target,
        step: 10_000,
        typable: false,
      },
      signal,
    );
  }

  private async setEntranceFee(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const target = num(call.args.value);
    if (target === undefined) return null;
    const current = (await this.link.getSnapshot()).entranceFee;
    await op.openFromToolbar("park", "park", signal);
    await op.selectTab("park", undefined, PARK_PAGE_PRICE, signal);
    return this.spinTo(
      {
        kind: "park",
        number: undefined,
        value: "price",
        up: "price_increase",
        down: "price_decrease",
        action: "parksetentrancefee",
        arg: "value",
        current,
        target,
        step: 10,
        typable: true,
      },
      signal,
    );
  }

  /**
   * Brings a spinner to a value: a few clicks on an arrow when it is close,
   * otherwise a click on the value and the number typed into the prompt.
   * Null when the control is not there or the game did something else.
   */
  private async spinTo(o: SpinOptions, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const delta = o.target - o.current;
    if (delta === 0) return null;
    const arrow = delta > 0 ? o.up : o.down;
    const clicks = Math.abs(delta) / o.step;
    const matches = o.matches ?? (() => true);

    // No arrow, no control: the park does not charge for this (the direct action explains why).
    if (!(await op.clickable(o.kind, o.number, arrow))) return null;

    let entry: MotorActionEntry | null = null;
    if (Number.isInteger(clicks) && clicks <= MAX_SPINNER_CLICKS) {
      entry = await op.stepSpinner(o.kind, o.number, arrow, clicks, o.action, signal);
    } else if (o.typable && (await op.clickable(o.kind, o.number, o.value))) {
      const mark = await op.engine.actionMark();
      await op.click(o.kind, o.number, o.value, signal);
      await op.typeAndConfirm(moneyText(o.target), signal);
      entry = await op.awaitAction(mark, o.action, signal, matches);
    } else {
      return null;
    }
    if (!entry) return null;
    // A refusal is the game's answer; anything else must be exactly the planned value.
    return !entry.ok || argEquals(entry, o.arg, o.target) ? resultOf(entry) : null;
  }

  private async setResearch(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const priorities = num(call.args.priorities);
    const funding = num(call.args.fundingAmount);
    if (priorities === undefined || funding === undefined) return null;
    await op.openFromToolbar("research", "research", signal);
    await op.selectTab("research", undefined, RESEARCH_PAGE_FUNDING, signal);

    let last: MotorActionEntry | null = null;
    const ran = async (mark: number): Promise<MotorActionEntry> => {
      const entry = await op.awaitAction(mark, "parksetresearchfunding", signal);
      if (!entry || !entry.ok) throw new UiFlowError("the research settings did not change");
      return entry;
    };

    if ((await this.link.getResearch()).funding !== funding) {
      if (!(await op.clickable("research", undefined, "research_funding_dropdown"))) return null;
      const mark = await op.engine.actionMark();
      if (!(await op.chooseFromDropdown("research", undefined, "research_funding_dropdown", { index: funding }, signal))) {
        throw new UiFlowError("the funding level is not offered");
      }
      last = await ran(mark);
    }
    for (let bit = 0; bit < PRIORITY_KEYS.length; bit++) {
      const key = PRIORITY_KEYS[bit];
      const wanted = (priorities & (1 << bit)) !== 0;
      const box = await op.widget("research", undefined, key);
      if (!box || (box.isPressed === true) === wanted) continue;
      if (box.isDisabled) throw new UiFlowError(`"${key}" cannot be changed`);
      const mark = await op.engine.actionMark();
      await op.click("research", undefined, key, signal);
      last = await ran(mark);
    }
    if (!last) return null;
    return argEquals(last, "priorities", priorities) && argEquals(last, "fundingAmount", funding) ? resultOf(last) : null;
  }

  private async startCampaign(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const type = num(call.args.type);
    const item = num(call.args.item);
    const weeks = num(call.args.duration);
    if (type === undefined || type < 0 || type > 5 || weeks === undefined) return null;
    const needsRide = type === 1 || type === 5;
    let ride: RideSummary | undefined;
    if (needsRide) {
      if (item === undefined) return null;
      ride = (await this.link.getRides()).find((r) => r.id === item);
      if (!ride) return null;
    }

    await op.openFromToolbar("finances", "finances", signal);
    await op.selectTab("finances", undefined, FINANCES_PAGE_MARKETING, signal);
    const button = `campaign_${type + 1}`;
    // A campaign that is already running has no button; the direct action says so properly.
    if (!(await op.clickable("finances", undefined, button))) return null;
    await op.click("finances", undefined, button, signal);
    await op.need("the campaign window opening", () => op.inspect("new_campaign"), signal);
    op.adopt("new_campaign");

    if (ride) {
      if (!(await op.clickable("new_campaign", undefined, "ride_dropdown"))) return null;
      if (!(await op.chooseFromDropdown("new_campaign", undefined, "ride_dropdown", { text: ride.name }, signal))) {
        throw new UiFlowError(`ride "${ride.name}" is not offered in the campaign list`);
      }
    }

    const extra = weeks - CAMPAIGN_DEFAULT_WEEKS;
    if (extra > 0) {
      if (!(await op.choreographer.hoverWidget("new_campaign", undefined, "weeks_increase", signal))) return null;
      for (let i = 0; i < extra; i++) {
        await op.engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
        await op.engine.wait(MOTOR_TIMING.quickPressMs * 2, signal);
      }
    }
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("new_campaign", undefined, "start", "parkmarketing", signal, (e) =>
      argEquals(e, "type", type),
    );
    if (!entry) return null;
    return !entry.ok || (argEquals(entry, "duration", weeks) && (!ride || argEquals(entry, "item", item)))
      ? resultOf(entry)
      : null;
  }

  // --- Guests --------------------------------------------------------------

  private async openGuest(id: number, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    op.adopt("guest", id);
    if (await op.inspect("guest", id)) return;
    const guest = (await this.link.getGuestsSummary()).sampleGuests.find((g) => g.id === id);
    let opened = false;
    if (guest && !(await op.engine.uiState())?.tool) {
      // Guests walk, so look again right before the click.
      const spot = await op.findInWorld(guest, (p) => p.entity === id, signal, { entities: true, reach: 12 });
      if (spot) {
        await op.clickAt(spot, signal);
        opened = (await op.engine.waitFor(() => op.inspect("guest", id), 1000, signal)) !== null;
      }
    }
    if (!opened && !(await op.engine.openWindow({ kind: "guest", id }))) {
      throw new UiFlowError(`the window of guest #${id} did not open`);
    }
  }

  private async renameGuest(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const id = num(call.args.peep);
    const name = call.args.name;
    if (id === undefined || typeof name !== "string") return null;

    await this.openGuest(id, signal);
    await op.selectTab("guest", id, GUEST_PAGE_OVERVIEW, signal);
    const mark = await op.engine.actionMark();
    await op.click("guest", id, "rename", signal);
    await op.typeAndConfirm(name, signal);
    const entry = await op.awaitAction(mark, "guestsetname", signal, (e) => argEquals(e, "peep", id));
    return entry && (!entry.ok || entry.args.name === name) ? resultOf(entry) : null;
  }

  private async runPairFlow(
    pickupCall: EngineActionCall,
    placeCall: EngineActionCall,
    signal?: AbortSignal,
  ): Promise<EngineActionResult[] | null> {
    try {
      return await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        return this.movePeepPair(pickupCall, placeCall, s);
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`peeppickup: not done through the game's windows (${err.message}); done directly.`);
      return null;
    }
  }

  private async movePeepPair(
    pickupCall: EngineActionCall,
    placeCall: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult[] | null> {
    const op = this.operator;
    const id = num(pickupCall.args.id);
    const destX = num(placeCall.args.x);
    const destY = num(placeCall.args.y);
    const destZ = num(placeCall.args.z);
    if (id === undefined || destX === undefined || destY === undefined || destZ === undefined) return null;

    const staff = (await this.link.getStaff()).some(s=>s.id===id);
    const kind = staff ? "staff" : "guest";
    if (staff) await this.openStaff(id, signal);
    else await this.openGuest(id, signal);
    await op.selectTab(kind, id, staff ? STAFF_PAGE_OVERVIEW : GUEST_PAGE_OVERVIEW, signal);
    if (!(await op.clickable(kind, id, "pickup"))) return null;

    const pickupEntry = await op.clickForAction(
      kind,
      id,
      "pickup",
      "peeppickup",
      signal,
      (e) => argEquals(e, "id", id) && argEquals(e, "type", PeepPickupType.PICKUP),
    );
    if (!pickupEntry) return null;
    const pickupResult = resultOf(pickupEntry);
    if (!pickupEntry.ok) {
      return [pickupResult, { ok: false, error: 1, cost: 0, errorMessage: "Person could not be picked up." }];
    }

    // Never leave a guest dangling in the hand if the window drop misses.
    const placeDirectly = async (): Promise<EngineActionResult[]> => {
      const fallback = await this.link.executeBatch([placeCall], true);
      const placeResult = fallback.results[0] ?? { ok: false, error: 1, cost: 0 };
      return [pickupResult, placeResult];
    };

    try {
      await op.need(
        "pickup tool arming",
        async () => {
          const tool = (await op.engine.uiState())?.tool;
          return tool?.window === kind && tool?.key === "pickup" ? tool : null;
        },
        signal,
      );
      const targetPoint = { x: destX + TILE_SIZE / 2, y: destY + TILE_SIZE / 2, z: destZ };
      const spot = await op.findInWorld(
        targetPoint,
        (p) => p.type === "footpath" || p.type === "water" || p.type === "terrain",
        signal,
        { reach: 16, strict: true },
      );
      if (!spot) {
        return await placeDirectly();
      }
      // OpenRCT2 `Guest.cpp` checks coordinates 16px below the pointer when placing a held guest.
      const clickPoint = { x: spot.x, y: Math.max(1, spot.y - 16) };
      const mark = await op.engine.actionMark();
      await op.clickAt(clickPoint, signal);
      const placeEntry = await op.awaitAction(
        mark,
        "peeppickup",
        signal,
        (e) => argEquals(e, "id", id) && argEquals(e, "type", PeepPickupType.PLACE),
      );
      if (!placeEntry) {
        return await placeDirectly();
      }
      return [pickupResult, resultOf(placeEntry)];
    } catch (err) {
      if (err instanceof UiFlowError) {
        return await placeDirectly();
      }
      await placeDirectly().catch(() => {});
      throw err;
    }
  }
}

function finish(results: EngineActionResult[]): ExecuteBatchResult {
  return { results, completedCount: results.filter((r) => r.ok).length };
}
