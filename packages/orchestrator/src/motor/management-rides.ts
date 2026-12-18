import {
  RideModifyType,
  RideSetSetting,
  RideSetAppearanceType,
  RideSetVehicleType,
  RideDepartFlag,
  RideStatus,
  type EngineActionCall,
  type MotorActionEntry,
} from "@neuro-coaster/protocol";
import { MOTOR_TIMING } from "./trajectories.ts";
import type { RideInspectPage } from "../stage/stage.ts";
import { UiFlowError } from "./ui-gestures.ts";
import { num, MAX_SPINNER_CLICKS, resultOf, type FlowOutcome } from "./ui-operator.ts";

import { argEquals, spinTo, type ManagementContext } from "./management-controls.ts";

/** Pages of the windows the flows visit. */
const RIDE_PAGE_MAIN = 0;
const RIDE_PAGE_VEHICLE = 1;
const RIDE_PAGE_OPERATING = 2;
const RIDE_PAGE_MAINTENANCE = 3;
const RIDE_PAGE_COLOUR = 4;
const RIDE_PAGE_MEASUREMENTS = 6;
const RIDE_PAGE_INCOME = 8;

const RIDE_INSPECT_PAGE: Record<RideInspectPage, number> = {
  main: RIDE_PAGE_MAIN,
  colour: RIDE_PAGE_COLOUR,
  measurements: RIDE_PAGE_MEASUREMENTS,
};
/** Tabs of the rides list a ride may be on. */
const RIDE_LIST_TABS = 3;

const STATUS_LIGHT: Record<number, string> = {
  [RideStatus.CLOSED]: "close_light",
  [RideStatus.OPEN]: "open_light",
  [RideStatus.TESTING]: "test_light",
};

export function rideFlows({ operator: op, link, note }: ManagementContext) {
  /** Opens the ride window onto a chosen inspection tab for viewers; returns false on UI fallback. */
  async function inspectRideWindow(
    rideId: number,
    page: RideInspectPage = "measurements",
    holdMs = 1400,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!op.usable) return false;
    try {
      await op.engine.run(async (s) => {
        await op.prepare(s);
        if (await op.inspect("ride_construction")) {
          await op.close("ride_construction", undefined, s);
        }
        await openRide(rideId, s);
        await op.selectTab("ride", rideId, RIDE_INSPECT_PAGE[page], s);
        if (holdMs > 0) {
          await op.engine.wait(holdMs, s);
        }
      }, signal);
      return true;
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      note(`inspectRide(#${rideId}): skipped window (${err.message}).`);
      return false;
    }
  }

  // --- Rides ---------------------------------------------------------------

  /**
   * Gets a ride's window open the way a player would: by clicking the ride
   * in the park, or failing that its row in the Rides list.
   */
  async function openRide(rideId: number, signal: AbortSignal): Promise<void> {
    // Noted before it opens, so a flow cut short still gets it closed.
    op.adopt("ride", rideId);
    if (await op.inspect("ride", rideId)) return;
    const isOpen = (): Promise<boolean> => op.inspect("ride", rideId).then((w) => w !== null);

    const ride = (await link.getRides()).find((r) => r.id === rideId);
    if (!ride) throw new UiFlowError(`ride #${rideId} is not in the park`);
    const station = ride.stations[0];
    // With a tool armed a click in the park would use the tool.
    if (station && !(await op.engine.uiState())?.tool) {
      const spot = await op.findInWorld(
        station,
        (p) => p.type === "ride" && p.ride === rideId && p.ghost !== true,
        signal,
      );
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

  async function renameRide(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const ride = num(call.args.ride);
    const name = call.args.name;
    if (ride === undefined || typeof name !== "string") return null;
    await openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    const mark = await op.engine.actionMark();
    await op.click("ride", ride, "rename", signal);
    await op.typeAndConfirm(name, signal);
    const entry = await op.awaitAction(mark, "ridesetname", signal, (e) => argEquals(e, "ride", ride));
    return entry && (!entry.ok || entry.args.name === name) ? resultOf(entry) : null;
  }

  /** The caller already owns the mouse and the current motor operation. */
  async function buildSetting(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    if (call.action === "ridesetprice") return setRidePrice(call, signal);
    if (call.action === "ridesetname") return renameRide(call, signal);
    if (call.action === "ridesetvehicle" || call.action === "ridesetsetting") return serviceSetting(call, signal);
    if (call.action === "ridesetappearance") return setAppearance(call, signal);
    if (call.action === "ridesetstatus") return setRideStatus(call, signal);
    return null;
  }

  async function setRidePrice(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const ride = num(call.args.ride);
    const target = num(call.args.price);
    if (ride === undefined || target === undefined) return null;
    const primary = call.args.isPrimaryPrice !== false;
    const current = (await link.getRides()).find((r) => r.id === ride)?.price[primary ? 0 : 1];
    if (current === undefined) return null;
    if (current === target) return { ok: true, error: 0, cost: 0 };

    await openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_INCOME, signal);
    const key = primary ? "primary_price" : "secondary_price";
    return spinTo(
      op,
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

  async function setRideStatus(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const ride = num(call.args.ride);
    const status = num(call.args.status);
    const light = status === undefined ? undefined : STATUS_LIGHT[status];
    if (ride === undefined || !light) return null;
    await openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    if (!(await op.clickable("ride", ride, light))) {
      // The default theme has one status dropdown. Open is always last,
      // regardless of whether the ride can be simulated or tested.
      if (status !== RideStatus.OPEN || !(await op.clickable("ride", ride, "open"))) return null;
      const mark = await op.engine.actionMark();
      if (!(await op.chooseFromDropdown("ride", ride, "open", "last", signal))) return null;
      const entry = await op.awaitAction(mark, "ridesetstatus", signal, (e) => argEquals(e, "ride", ride));
      return entry && argEquals(entry, "status", status) ? resultOf(entry) : null;
    }
    const entry = await op.clickForAction("ride", ride, light, "ridesetstatus", signal, (e) =>
      argEquals(e, "ride", ride),
    );
    return entry && (!entry.ok || argEquals(entry, "status", status)) ? resultOf(entry) : null;
  }

  async function refurbish(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const ride = num(call.args.ride);
    if (ride === undefined) return null;
    await openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAINTENANCE, signal);
    // The game shares the confirmation window class with demolition.
    // Only accept a newly opened prompt following our own Refurbish click.
    if (await op.inspect("ride_prompt"))
      return { ok: false, error: 1, cost: 0, errorMessage: "Another ride prompt is open." };
    await op.click("ride", ride, "refurbish", signal);
    await op.need("refurbish prompt", () => op.inspect("ride_prompt"), signal);
    const entry = await op.clickForAction(
      "ride_prompt",
      undefined,
      "confirm",
      "ridedemolish",
      signal,
      (e) => argEquals(e, "ride", ride) && argEquals(e, "modifyType", RideModifyType.RENEW),
    );
    // An unconfirmed paid action must never be replayed.
    return entry
      ? resultOf(entry)
      : { ok: false, error: 1, cost: 0, errorMessage: "Check reliability before retrying refurbishment." };
  }

  /** Ride themes always address scheme zero. A fresh colour page starts there. */
  async function setAppearance(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.ride);
    const value = num(call.args.value);
    const type = num(call.args.type);
    if (id === undefined || type === undefined || value === undefined || call.args.index !== 0) return null;
    const channels: Record<number, string> = {
      [RideSetAppearanceType.TRACK_COLOUR_MAIN]: "main_colour",
      [RideSetAppearanceType.TRACK_COLOUR_ADDITIONAL]: "additional_colour",
      [RideSetAppearanceType.TRACK_COLOUR_SUPPORTS]: "support_colour",
      [RideSetAppearanceType.VEHICLE_COLOUR_BODY]: "vehicle_body_colour",
      [RideSetAppearanceType.VEHICLE_COLOUR_TRIM]: "vehicle_trim_colour",
      [RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY]: "vehicle_tertiary_colour",
    };
    const key = channels[type];
    if (!key) return null;
    await openRide(id, signal);
    await op.selectTab("ride", id, RIDE_PAGE_COLOUR, signal);
    // The colour page hides channels unsupported by the current track or cars.
    // A missing window or a disabled control is not evidence of an unsupported channel.
    const widget = await op.widget("ride", id, key);
    if (widget?.onPage && widget.isVisible === false) {
      return { ok: true, cost: 0, error: 0 };
    }
    if (!widget?.onPage || !widget.isVisible || widget.isDisabled) {
      note(`Ride #${id} has no available ${key} control. Applying the colour directly.`);
      return null;
    }
    const index = (await op.engine.uiState())?.colourOrder?.indexOf(value) ?? -1;
    if (index < 0) return null;
    const mark = await op.engine.actionMark();
    if (!(await op.chooseFromDropdown("ride", id, key, { index }, signal))) return null;
    const entry = await op.awaitAction(
      mark,
      call.action,
      signal,
      (e) =>
        argEquals(e, "ride", id) &&
        argEquals(e, "type", type) &&
        argEquals(e, "index", 0) &&
        argEquals(e, "value", value),
    );
    return entry ? resultOf(entry) : null;
  }

  async function serviceSetting(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.ride);
    const target = num(call.args.value);
    const setting = num(call.args.setting);
    if (id === undefined || target === undefined) return null;
    const ride = (await link.getRides()).find((r) => r.id === id);
    const m = ride?.maintenance;
    if (!m) return null;
    const vehicle = call.action === "ridesetvehicle";
    const inspection = setting === RideSetSetting.INSPECTION_INTERVAL;
    await openRide(id, signal);
    await op.selectTab("ride", id, vehicle ? RIDE_PAGE_VEHICLE : inspection ? RIDE_PAGE_MAINTENANCE : RIDE_PAGE_OPERATING, signal);
    const matches = (e: MotorActionEntry) =>
      argEquals(e, "ride", id) && (vehicle ? argEquals(e, "type", call.args.type) : argEquals(e, "setting", setting));
    const mark = await op.engine.actionMark();
    if (setting === RideSetSetting.MODE) {
      if (ride.operation?.mode === target) return { ok: true, error: 0, cost: 0 };
      const index = (await op.inspect("ride", id))?.rideModes?.indexOf(target) ?? -1;
      if (index < 0 || !(await op.chooseFromDropdown("ride", id, "mode_dropdown", { index }, signal))) return null;
    } else if (inspection) {
      if (!(await op.chooseFromDropdown("ride", id, "inspection_interval_dropdown", { index: target }, signal)))
        return null;
    } else if (setting === RideSetSetting.DEPARTURE) {
      for (const [bit, key] of [
        [RideDepartFlag.SYNCHRONISE_WITH_ADJACENT_STATIONS, "synchronise"],
        [RideDepartFlag.LEAVE_WHEN_ANOTHER_ARRIVES, "leave_when_another_arrives"],
        [RideDepartFlag.WAIT_FOR_LOAD, "load_checkbox"],
        [RideDepartFlag.WAIT_FOR_MINIMUM_LENGTH, "minimum_length_checkbox"],
        [RideDepartFlag.WAIT_FOR_MAXIMUM_LENGTH, "maximum_length_checkbox"],
      ] as const) {
        if ((target ^ m.departFlags) & bit) await op.click("ride", id, key, signal);
      }
      if ((target ^ m.departFlags) & RideDepartFlag.WAIT_FOR_LOAD_MASK) {
        if (
          !(await op.chooseFromDropdown(
            "ride",
            id,
            "load_dropdown",
            { index: target & RideDepartFlag.WAIT_FOR_LOAD_MASK },
            signal,
          ))
        )
          return null;
      }
    } else {
      const window = await op.inspect("ride", id);
      const spinners: Record<number, [string, number | undefined]> = vehicle
        ? {
            [RideSetVehicleType.NUM_CARS_PER_TRAIN]: [
              "cars_per_train",
              window?.carsPerTrain ?? ride.operation?.numCarsPerTrain,
            ],
            [RideSetVehicleType.NUM_TRAINS]: ["trains", window?.numTrains ?? ride.operation?.numTrains],
          }
        : {
            [RideSetSetting.MIN_WAITING_TIME]: ["minimum_length", m.minWait],
            [RideSetSetting.MAX_WAITING_TIME]: ["maximum_length", m.maxWait],
            [RideSetSetting.LIFT_HILL_SPEED]: ["lift_hill_speed", ride.operation?.liftHillSpeed],
            [RideSetSetting.OPERATION]: ["mode_tweak", window?.operationOption],
          };
      const spinner = spinners[(vehicle ? num(call.args.type) : setting) ?? -1];
      if (!spinner) return null;
      const [key, current] = spinner;
      if (current === undefined) return null;
      if (current === target) return { ok: true, error: 0, cost: 0 };
      // Launch text input uses display speeds. Spinner actions use the engine's raw value.
      if (
        vehicle ||
        setting === RideSetSetting.LIFT_HILL_SPEED ||
        setting === RideSetSetting.OPERATION ||
        Math.abs(current - target) <= MAX_SPINNER_CLICKS
      )
        return spinTo(
          op,
          {
            kind: "ride",
            number: id,
            value: key,
            up: key + "_increase",
            down: key + "_decrease",
            action: call.action,
            arg: "value",
            current,
            target,
            step: 1,
            typable: false,
            matches,
          },
          signal,
        );
      await op.click("ride", id, key, signal);
      await op.typeAndConfirm(String(target), signal);
    }
    const entry = await op.awaitAction(mark, call.action, signal, (e) => matches(e) && argEquals(e, "value", target));
    return entry ? resultOf(entry) : null;
  }

  async function demolishRide(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const ride = num(call.args.ride);
    if (ride === undefined) return null;
    await openRide(ride, signal);
    await op.selectTab("ride", ride, RIDE_PAGE_MAIN, signal);
    await op.click("ride", ride, "demolish", signal);
    await op.need("the demolish prompt opening", () => op.inspect("ride_prompt"), signal);
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("ride_prompt", undefined, "confirm", "ridedemolish", signal, (e) =>
      argEquals(e, "ride", ride),
    );
    if (!entry) return null;
    // The game closes a demolished ride's window by itself.
    if (entry.ok) await op.engine.waitFor(async () => !(await op.inspect("ride", ride)), 800, signal);
    return resultOf(entry);
  }

  return {
    inspectRideWindow,
    buildSetting,
    renameRide,
    setRidePrice,
    setRideStatus,
    serviceSetting,
    setAppearance,
    refurbish,
    demolishRide,
  };
}
