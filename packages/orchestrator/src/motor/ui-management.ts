import {
  PeepPickupType,
  RideModifyType,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
} from "@neuro-coaster/protocol";
import type { RideInspectPage } from "../stage/stage.ts";
import { finiteNumber as num, UiFlowError, type ActionFlow, type FlowOutcome, type UiOperator } from "./ui-operator.ts";

import { finish, type ManagementLink } from "./management-controls.ts";
import { rideFlows } from "./management-rides.ts";
import { peopleFlows } from "./management-people.ts";
import { parkFlows } from "./management-park.ts";

export { moneyText, type ManagementLink } from "./management-controls.ts";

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

  private readonly rides: ReturnType<typeof rideFlows>;
  private readonly people: ReturnType<typeof peopleFlows>;
  private readonly park: ReturnType<typeof parkFlows>;

  constructor(operator: UiOperator, link: ManagementLink, note: (message: string) => void = () => {}) {
    this.operator = operator;
    this.link = link;
    this.note = note;
    const context = { operator, link, note };
    this.rides = rideFlows(context);
    this.people = peopleFlows(context);
    this.park = parkFlows(context);
  }

  /** Whether any call would be clicked through right now. */
  get active(): boolean {
    return this.operator.usable;
  }

  /** Runs the calls in order, by clicking where there is a flow. Same contract as `execute_batch`. */
  async perform(
    calls: EngineActionCall[],
    stopOnError: boolean,
    signal?: AbortSignal,
    progress?: (detail: string) => void,
  ): Promise<ExecuteBatchResult> {
    const results: EngineActionResult[] = [];
    let direct: EngineActionCall[] = [];
    let patrolChanged = false;

    /** Runs the calls waiting for the direct route. False when the batch has to stop. */
    const flush = async (): Promise<boolean> => {
      if (direct.length === 0) return true;
      const batch = direct;
      direct = [];
      const painted =
        this.operator.usable && batch[0].action === "staffsetpatrolarea"
          ? await this.people.paintPatrol(batch, signal, progress)
          : null;
      const res = painted ?? (await this.link.executeBatch(batch, stopOnError));
      results.push(...res.results);
      if (!painted && batch.some((call, i) => call.action === "staffsetpatrolarea" && res.results[i]?.ok))
        patrolChanged = true;
      return !(stopOnError && (res.results.length < batch.length || res.results.some((r) => !r.ok)));
    };

    try {
      for (let i = 0; i < calls.length; i++) {
        signal?.throwIfAborted();
        const call = calls[i]!;
        const next = calls[i + 1];
        // A patrol gesture must stay on one staff member, separate from other actions.
        const prev = direct.at(-1);
        if (
          prev &&
          this.operator.usable &&
          (call.action === "staffsetpatrolarea" || prev.action === "staffsetpatrolarea") &&
          (call.action !== prev.action || call.args.id !== prev.args.id)
        ) {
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
          const pairOutcome = await this.people.runPairFlow(call, next, signal);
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
      if (patrolChanged && this.operator.usable) await this.people.showPatrolAreas(signal);
      return finish(results);
    } catch (err) {
      // An abort: leave nothing on screen that a later scene would trip over.
      await this.operator.dropEverything();
      throw err;
    }
  }

  /** Closes the windows the flows left open. */
  settle(signal?: AbortSignal): Promise<void> {
    if (!this.operator.needsCleanup) return Promise.resolve();
    return this.operator.engine.run((s) => this.operator.settle(s), signal).catch(() => this.operator.dropEverything());
  }

  /** Opens the ride window onto a chosen inspection tab for viewers; returns false on UI fallback. */
  async inspectRideWindow(
    rideId: number,
    page: RideInspectPage = "measurements",
    holdMs = 1400,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.rides.inspectRideWindow(rideId, page, holdMs, signal);
  }

  /** Build steps already own the mouse, so do not start a nested operation. */
  buildSetting(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    return this.rides.buildSetting(call, signal);
  }

  private async runFlow(call: EngineActionCall, flow: ActionFlow, signal?: AbortSignal): Promise<FlowOutcome> {
    try {
      return await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        return flow(call, s);
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      if (flow === this.rides.refurbish) {
        return { ok: false, error: 1, cost: 0, errorMessage: "Refurbishment unconfirmed. Inspect before retrying." };
      }
      this.note(`${call.action}: not done through the game's windows (${err.message}); done directly.`);
      return null;
    }
  }

  private flowFor(call: EngineActionCall): ActionFlow | null {
    switch (call.action) {
      case "ridesetname":
        return this.rides.renameRide;
      case "ridesetprice":
        return this.rides.setRidePrice;
      case "ridesetstatus":
        return this.rides.setRideStatus;
      case "ridesetappearance":
        return call.rideService ? this.rides.setAppearance : null;
      case "ridesetsetting":
      case "ridesetvehicle":
        return call.rideService ? this.rides.serviceSetting : null;
      case "ridedemolish":
        if (call.args.modifyType === RideModifyType.RENEW) return this.rides.refurbish;
        return call.args.modifyType === RideModifyType.DEMOLISH ? this.rides.demolishRide : null;
      case "staffhire":
        return this.people.hireStaff;
      case "stafffire":
        return this.people.fireStaff;
      case "staffsetorders":
        return this.people.setStaffOrders;
      case "landbuyrights":
        return this.park.buyParcel;
      case "parksetloan":
        return this.park.setLoan;
      case "parksetentrancefee":
        return this.park.setEntranceFee;
      case "parksetresearchfunding":
        return this.park.setResearch;
      case "parkmarketing":
        return this.park.startCampaign;
      case "guestsetname":
        return this.people.renameGuest;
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
}
