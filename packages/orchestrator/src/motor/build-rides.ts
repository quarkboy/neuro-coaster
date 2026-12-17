import {
  type EngineActionCall,
  type EngineActionResult,
  type MotorUiState,
  type MotorWindowKind,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { BuildPlan, BuildStep } from "../solver/build-plan.ts";
import { clickItem, hoverItem } from "./ui-gestures.ts";
import { num, UiFlowError } from "./ui-operator.ts";
import { MOTOR_TIMING } from "./trajectories.ts";

import { PLACE_MS, hutTarget, need, okResult, sameSpot, tileCentre, type BuildTools } from "./build-tools.ts";

/** A whole track design is one action, but a long one. */
const DESIGN_PLACE_MS = 5000;

/** Ride selection and placement share the creation receipt, including a
 * stranded ride ID that the caller must demolish if selection fails. */
export function ridePlacement({ engine, choreographer, worldSight }: BuildTools, plan: BuildPlan) {
  const receipt = { rideId: undefined as number | undefined, cost: 0, done: new Set<number>() };

  async function begin(signal: AbortSignal) {
    if (!plan.ride) return;
    await frameSite(signal);
    await pickRide(signal);
    if (plan.design) await placeDesign(signal);
  }

  /** Brings the site on screen before any window opens over it. */
  async function frameSite(signal: AbortSignal): Promise<void> {
    const first = plan.steps.find((s) => s.kind === "track");
    const x = num(first?.call.args.x);
    const y = num(first?.call.args.y);
    if (x === undefined || y === undefined) return;
    const point = tileCentre(x, y, plan.baseZ);
    await choreographer.frameWorld(point, signal);
    await faceSite(point, signal);
  }

  /**
   * Turns the view when something stands between the camera and the site, so
   * the placement can be watched. The click itself does not depend on it: the
   * tools work on a pinned height and cannot be blocked by what is in front.
   */
  async function faceSite(point: WorldXYZ, signal: AbortSignal): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      const at = (await engine.worldToScreen([point]))?.points[0];
      if (!at) return;
      const seen = await engine.pick(at);
      // Trees and fences are everywhere and are cleared by the build; only something big is worth a turn.
      if (!seen || (seen.type !== "ride" && seen.type !== "large_scenery")) return;
      // After the fourth turn the view is back where it started.
      if (!(await choreographer.clickWidget("top_toolbar", undefined, "rotate_clockwise", {}, signal))) return;
      await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);
      await choreographer.frameWorld(point, signal);
    }
  }

  async function pickRide(signal: AbortSignal): Promise<void> {
    const ride = plan.ride;
    if (!ride) return;

    if (!(await choreographer.clickWidget("top_toolbar", undefined, "construct_ride", {}, signal))) {
      throw new UiFlowError("New Ride button not clickable");
    }
    await need(engine, () => engine.inspectWindow("construct_ride"), "New Ride window", signal);

    const query = {
      kind: "construct_ride" as const,
      rideType: ride.rideType,
      rideObject: ride.rideObject,
    };
    let item = await engine.locate({ ...query, scroll: true });
    if (!item) throw new UiFlowError("ride type unknown to the New Ride window");
    if (item.index < 0) {
      if (!(await choreographer.clickWidget("construct_ride", undefined, `tab_${item.page + 1}`, {}, signal))) {
        throw new UiFlowError("ride category tab not clickable");
      }
      item = await need(
        engine,
        async () => {
          const found = await engine.locate({ ...query, scroll: true });
          return found && found.index >= 0 ? found : null;
        },
        "ride in its category list",
        signal,
      );
    }

    const mark = await engine.actionMark();
    await clickItem(engine, item, signal, "cell");

    if (plan.design) {
      await need(engine, () => engine.inspectWindow("track_list"), "track design list", signal);
      return;
    }
    if (plan.kind === "custom_ride" || plan.kind === "transport_ride") {
      // Rides with saved designs first offer a "Build custom design" row.
      const next = await need(
        engine,
        async () => {
          if ((await engine.uiState())?.construction?.placing) return "construction";
          return (await engine.inspectWindow("track_list")) ? "list" : null;
        },
        "custom construction or design list",
        signal,
      );
      if (next === "list") {
        const row = await engine.locate({ kind: "track_list", name: "", scroll: true });
        if (!row || row.index !== 0) throw new UiFlowError("custom design row missing");
        await clickItem(engine, row, signal, "cell");
      }
    }
    const state = await need(
      engine,
      async () => {
        const ui = await engine.uiState();
        return ui?.construction?.placing ? ui : null;
      },
      "ride construction window",
      signal,
    );
    const created = (await engine.actionsSince(mark)).find((e) => e.action === "ridecreate" && e.ok);
    receipt.rideId = created?.ride ?? state.construction?.ride;
    receipt.cost += created?.cost ?? 0;
    if (receipt.rideId === undefined || receipt.rideId < 0) throw new UiFlowError("no ride was created");
  }

  // --- Track designs -----------------------------------------------------

  async function placeDesign(signal: AbortSignal): Promise<void> {
    const design = plan.design;
    const firstIndex = plan.steps.findIndex((s) => s.kind === "track");
    const first = plan.steps[firstIndex];
    const x = num(first?.call.args.x);
    const y = num(first?.call.args.y);
    // The design tool starts at the track head. A descending first
    // piece has its base below that head (e.g. a reverse-incline shuttle).
    const z = plan.baseZ;
    const direction = num(first?.call.args.direction);
    if (!design || !first || x === undefined || y === undefined || direction === undefined) {
      throw new UiFlowError("plan has no track to anchor the design on");
    }

    // The plan only reserved room for the ride itself.
    if ((await engine.uiState())?.designScenery) {
      await choreographer.clickWidget("track_list", undefined, "toggle_scenery", {}, signal);
      await need(engine, async () => (await engine.uiState())?.designScenery === false, "scenery switched off", signal);
    }

    const query = { kind: "track_list" as const, name: design.name };
    const row = await engine.locate({ ...query, scroll: true });
    if (!row || row.index < 0) throw new UiFlowError(`design "${design.name}" is not in the list`);
    await hoverItem(engine, row, signal);
    // Hovering a row loads its design; a click before that is refused.
    await need(engine, async () => (await engine.locate(query))?.ready === true, "design preview", signal);
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await need(engine, async () => (await engine.uiState())?.trackPlace ?? null, "design placement window", signal);

    await engine.setPlacement(z);
    const point = tileCentre(x, y, z);
    await hoverWorld(point, signal);
    await rotateTo("track_place", direction, (ui) => ui.trackPlace?.direction, signal);
    await hoverWorld(point, signal);
    // Let the preview settle where the click will land.
    await engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "trackdesign") ?? null,
      DESIGN_PLACE_MS,
      signal,
    );
    await engine.setPlacement(null);
    if (!placed?.ok) throw new UiFlowError(`the game refused the design: ${placed?.error ?? "no placement happened"}`);

    const entries = await engine.actionsSince(mark);
    // The log also holds rides the game created and dropped while trying heights.
    const rideId = (await engine.uiState())?.currentRide;
    if (rideId === undefined || rideId < 0) throw new UiFlowError("placed design has no ride");
    receipt.rideId = rideId;
    receipt.cost += placed.cost;

    // The paths were planned against exact hut positions; a design that landed
    // anywhere else is taken back and built from the plan instead.
    const built = (action: string, call: EngineActionCall, keys: readonly string[]): boolean =>
      entries.some((e) => e.ok && e.action === action && sameSpot(e, call, keys));
    const where = placed.args.z === z && sameSpot(placed, first.call, ["x", "y", "direction"]);
    const huts = plan.steps.filter((s) => s.kind === "entrance" || s.kind === "exit");
    const nestedLogged = entries.some((e) => e.action === "rideentranceexitplace");
    const hutsMatch = !nestedLogged || huts.every((s) => built("rideentranceexitplace", s.call, ["x", "y", "isExit"]));
    if (!where || !hutsMatch) throw new UiFlowError("design was placed differently from the plan");

    plan.steps.forEach((s, i) => {
      // The game applied the design's own operating settings along with its track.
      const setting = s.call.action === "ridesetsetting" || s.call.action === "ridesetvehicle";
      if (setting || s.kind === "track" || s.kind === "entrance" || s.kind === "exit") receipt.done.add(i);
    });
  }

  // --- Flat rides and stalls ---------------------------------------------

  async function placeFlatRide(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const ui = await engine.uiState();
    if (!ui?.construction?.placing || ui.construction.ride !== receipt.rideId) return null;
    const x = num(call.args.x);
    const y = num(call.args.y);
    const z = num(call.args.z);
    const direction = num(call.args.direction);
    if (x === undefined || y === undefined || z === undefined || direction === undefined) return null;

    await engine.setPlacement(z);
    const point = tileCentre(x, y, z);
    await hoverWorld(point, signal);
    // Stalls turn to face a path while hovering, so the direction is read only now.
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);
    await rotateTo("ride_construction", direction, (state) => state.construction?.direction, signal);
    await hoverWorld(point, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "trackplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    await engine.setPlacement(null);
    if (!placed) throw new UiFlowError("placement click built nothing");
    if (!sameSpot(placed, call, ["x", "y", "z", "direction"])) {
      return {
        ok: false,
        error: 1,
        cost: 0,
        errorMessage: `${plan.label} was placed off its planned site.`,
      };
    }
    void step;
    return okResult(placed.cost);
  }

  async function placeHut(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const kind = step.kind === "exit" ? "exit" : "entrance";
    const ui = await engine.uiState();
    if (!ui?.construction || ui.construction.ride !== receipt.rideId) return null;
    const x = num(call.args.x);
    const y = num(call.args.y);
    const direction = num(call.args.direction);
    if (x === undefined || y === undefined || direction === undefined) return null;

    if (ui.construction.hut !== kind) {
      if (!(await choreographer.clickWidget("ride_construction", undefined, kind, {}, signal))) return null;
      await need(engine, async () => (await engine.uiState())?.construction?.hut === kind, `${kind} tool`, signal);
    }

    const point = hutTarget(x, y, step.z ?? plan.baseZ, direction);
    await hoverWorld(point, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "rideentranceexitplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    if (!placed) {
      const refused = (await engine.actionsSince(mark)).find((e) => e.action === "rideentranceexitplace" && !e.ok);
      throw new UiFlowError(
        refused?.error ? `the game refused the ${kind}: ${refused.error}` : `${kind} click built nothing`,
      );
    }
    // A hut on the wrong tile is replaced when the caller runs the planned action.
    if (!sameSpot(placed, call, ["x", "y", "direction"])) throw new UiFlowError(`${kind} landed off its planned tile`);
    return okResult(placed.cost);
  }

  /**
   * Opens the ride with the light in its own window, which the game has had
   * open since the ride was completed, and then closes that window.
   */
  async function openRide(call: EngineActionCall, signal: AbortSignal): Promise<EngineActionResult | null> {
    const { rideId } = receipt;
    // Stalls open themselves the moment they are placed.
    if (rideId === undefined || plan.kind === "stall") return null;
    await engine.setPlacement(null);
    if (!(await engine.openWindow({ kind: "ride", id: rideId, tab: 0 }))) return null;

    const mark = await engine.actionMark();
    let result: EngineActionResult | null = null;
    if (await choreographer.clickWidget("ride", rideId, "open_light", {}, signal)) {
      const opened = await engine.waitFor(
        async () => (await engine.actionsSince(mark)).find((e) => e.action === "ridesetstatus") ?? null,
        PLACE_MS,
        signal,
      );
      // A refusal is left to the planned action, which reports the reason properly.
      if (opened?.ok && num(opened.args.status) === num(call.args.status)) result = okResult(opened.cost);
    }
    await choreographer.closeWindow("ride", rideId, signal);
    return result;
  }
  /** Clicks the rotate button of a window until the tool faces the planned way. */
  async function rotateTo(
    kind: MotorWindowKind,
    direction: number,
    read: (ui: MotorUiState) => number | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      const ui = await engine.uiState();
      const current = ui ? read(ui) : undefined;
      if (current === undefined) throw new UiFlowError(`${kind} window closed`);
      if (current === (direction & 3)) return;
      if (!(await choreographer.clickWidget(kind, undefined, "rotate", {}, signal))) {
        throw new UiFlowError(`${kind} cannot be rotated`);
      }
      await need(
        engine,
        async () => {
          const next = await engine.uiState();
          return next !== null && read(next) !== current;
        },
        "rotation",
        signal,
      );
    }
    throw new UiFlowError(`${kind} never reached direction ${direction}`);
  }

  async function hoverWorld(point: WorldXYZ, signal: AbortSignal): Promise<void> {
    const { at } = await worldSight.sight(point, signal, { strict: false });
    await engine.moveCursor(at, { targetWidth: 32 }, signal);
  }

  return { receipt, begin, placeFlatRide, placeHut, openRide };
}
