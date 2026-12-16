import {
  TILE_SIZE,
  TrackElemType,
  TrackPlaceFlag,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import type { BuildStepContext } from "../stage/stage.ts";
import { slidePieces } from "../solver/ride-design.ts";
import { hutTarget } from "./build-tools.ts";
import { ConstructionView } from "./construction-view.ts";
import { UiBuild } from "./ui-builder.ts";
import { MOTOR_TIMING } from "./trajectories.ts";
import { finiteNumber as num, resultOf, UiFlowError, type FlowOutcome, type UiOperator } from "./ui-operator.ts";

export const COASTER_BUILDER_ACTIONS: ReadonlySet<string> = new Set([
  "trackplace",
  "trackremove",
  "rideentranceexitplace",
]);

const STATION_TYPES: ReadonlySet<number> = new Set([
  TrackElemType.BEGIN_STATION,
  TrackElemType.MIDDLE_STATION,
  TrackElemType.END_STATION,
]);

type PieceControl =
  | { kind: "station" }
  | { kind: "normal"; dirKey: string; slopeKey: string; bankKey: string }
  | { kind: "helix"; dirKey: string; bankKey: string; helixSlopeKey: "slope_up_steep" | "slope_down_steep" }
  | { kind: "special"; trackType: number };

const NORMAL_PIECE_CONTROLS: Readonly<Record<number, { dirKey: string; slopeKey: string; bankKey: string }>> = {
  [TrackElemType.FLAT]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.REVERSE_FREEFALL_SLOPE]: { dirKey: "straight", slopeKey: "slope_up", bankKey: "bank_straight" },
  [TrackElemType.UP_90]: { dirKey: "straight", slopeKey: "slope_up_vertical", bankKey: "bank_straight" },
  [TrackElemType.UP_60_TO_UP_90]: { dirKey: "straight", slopeKey: "slope_up_vertical", bankKey: "bank_straight" },
  [TrackElemType.UP_90_TO_UP_60]: { dirKey: "straight", slopeKey: "slope_up_steep", bankKey: "bank_straight" },
  [TrackElemType.DOWN_90]: { dirKey: "straight", slopeKey: "slope_down_vertical", bankKey: "bank_straight" },
  [TrackElemType.DOWN_60_TO_DOWN_90]: { dirKey: "straight", slopeKey: "slope_down_vertical", bankKey: "bank_straight" },
  [TrackElemType.DOWN_90_TO_DOWN_60]: { dirKey: "straight", slopeKey: "slope_down_steep", bankKey: "bank_straight" },
  [TrackElemType.UP_25]: { dirKey: "straight", slopeKey: "slope_up", bankKey: "bank_straight" },
  [TrackElemType.UP_60]: { dirKey: "straight", slopeKey: "slope_up_steep", bankKey: "bank_straight" },
  [TrackElemType.FLAT_TO_UP_25]: { dirKey: "straight", slopeKey: "slope_up", bankKey: "bank_straight" },
  [TrackElemType.UP_25_TO_UP_60]: { dirKey: "straight", slopeKey: "slope_up_steep", bankKey: "bank_straight" },
  [TrackElemType.UP_60_TO_UP_25]: { dirKey: "straight", slopeKey: "slope_up", bankKey: "bank_straight" },
  [TrackElemType.UP_25_TO_FLAT]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.DOWN_25]: { dirKey: "straight", slopeKey: "slope_down", bankKey: "bank_straight" },
  [TrackElemType.DOWN_60]: { dirKey: "straight", slopeKey: "slope_down_steep", bankKey: "bank_straight" },
  [TrackElemType.FLAT_TO_DOWN_25]: { dirKey: "straight", slopeKey: "slope_down", bankKey: "bank_straight" },
  [TrackElemType.DOWN_25_TO_DOWN_60]: { dirKey: "straight", slopeKey: "slope_down_steep", bankKey: "bank_straight" },
  [TrackElemType.DOWN_60_TO_DOWN_25]: { dirKey: "straight", slopeKey: "slope_down", bankKey: "bank_straight" },
  [TrackElemType.DOWN_25_TO_FLAT]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_straight" },
  // OpenRCT2 RideConstruction curve buttons:
  // *_curve_very_small = 1-tile, *_curve_small = 3-tile (tight), *_curve = 5-tile (wide), *_curve_large = 45deg diag.
  [TrackElemType.LEFT_QUARTER_TURN_5_TILES]: { dirKey: "left_curve", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.RIGHT_QUARTER_TURN_5_TILES]: { dirKey: "right_curve", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.LEFT_QUARTER_TURN_3_TILES]: { dirKey: "left_curve_small", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.RIGHT_QUARTER_TURN_3_TILES]: { dirKey: "right_curve_small", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.LEFT_QUARTER_TURN_1_TILE]: { dirKey: "left_curve_very_small", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.RIGHT_QUARTER_TURN_1_TILE]: { dirKey: "right_curve_very_small", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.FLAT_TO_LEFT_BANK]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_left" },
  [TrackElemType.FLAT_TO_RIGHT_BANK]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_right" },
  [TrackElemType.LEFT_BANK_TO_FLAT]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.RIGHT_BANK_TO_FLAT]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_straight" },
  [TrackElemType.LEFT_BANK]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_left" },
  [TrackElemType.RIGHT_BANK]: { dirKey: "straight", slopeKey: "level", bankKey: "bank_right" },
  [TrackElemType.LEFT_BANKED_QUARTER_TURN_3_TILES]: { dirKey: "left_curve_small", slopeKey: "level", bankKey: "bank_left" },
  [TrackElemType.RIGHT_BANKED_QUARTER_TURN_3_TILES]: { dirKey: "right_curve_small", slopeKey: "level", bankKey: "bank_right" },
  [TrackElemType.BANKED_LEFT_QUARTER_TURN_5_TILES]: { dirKey: "left_curve", slopeKey: "level", bankKey: "bank_left" },
  [TrackElemType.BANKED_RIGHT_QUARTER_TURN_5_TILES]: { dirKey: "right_curve", slopeKey: "level", bankKey: "bank_right" },
};

const HELIX_PIECE_CONTROLS: Readonly<
  Record<number, { dirKey: string; bankKey: string; helixSlopeKey: "slope_up_steep" | "slope_down_steep" }>
> = {
  [TrackElemType.LEFT_HALF_BANKED_HELIX_UP_SMALL]: {
    dirKey: "left_curve_small",
    bankKey: "bank_left",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_SMALL]: {
    dirKey: "right_curve_small",
    bankKey: "bank_right",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_SMALL]: {
    dirKey: "left_curve_small",
    bankKey: "bank_left",
    helixSlopeKey: "slope_down_steep",
  },
  [TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL]: {
    dirKey: "right_curve_small",
    bankKey: "bank_right",
    helixSlopeKey: "slope_down_steep",
  },
  [TrackElemType.LEFT_HALF_BANKED_HELIX_UP_LARGE]: {
    dirKey: "left_curve",
    bankKey: "bank_left",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_LARGE]: {
    dirKey: "right_curve",
    bankKey: "bank_right",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_LARGE]: {
    dirKey: "left_curve",
    bankKey: "bank_left",
    helixSlopeKey: "slope_down_steep",
  },
  [TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_LARGE]: {
    dirKey: "right_curve",
    bankKey: "bank_right",
    helixSlopeKey: "slope_down_steep",
  },
  [TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_UP]: {
    dirKey: "left_curve",
    bankKey: "bank_left",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP]: {
    dirKey: "right_curve",
    bankKey: "bank_right",
    helixSlopeKey: "slope_up_steep",
  },
  [TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN]: {
    dirKey: "left_curve",
    bankKey: "bank_left",
    helixSlopeKey: "slope_down_steep",
  },
  [TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN]: {
    dirKey: "right_curve",
    bankKey: "bank_right",
    helixSlopeKey: "slope_down_steep",
  },
};

function isStationTrack(trackType: number): boolean {
  return STATION_TYPES.has(trackType);
}


function uncoveredType(type: number): number {
  return slidePieces[type - 68] ?? type;
}

function pieceControlFor(trackType: number): PieceControl {
  if (isStationTrack(trackType)) return { kind: "station" };
  const base = uncoveredType(trackType);
  const diagonalStraight: Record<number, number> = {141:0,142:4,144:6,147:9,148:10,150:12,153:15};
  const normal = NORMAL_PIECE_CONTROLS[diagonalStraight[base] ?? base];
  if (normal) return { kind: "normal", ...normal };
  for (const [first, size] of [[34,""], [46,"_small"], [133,"_large"], [217,"_small"], [221,""], [293,"_large"], [297,"_large"]] as const) {
    const offset = base - first;
    if (offset < 0 || offset > 3) continue;
    const side = offset % 2 === 0 ? "left" : "right";
    return { kind: "normal", dirKey: side + "_curve" + size,
      slopeKey: first === 133 ? "level" : offset < 2 ? "slope_up" : "slope_down",
      bankKey: first === 217 || first === 221 ? "bank_" + side : "bank_straight" };
  }
  const helix = HELIX_PIECE_CONTROLS[trackType];
  if (helix) return { kind: "helix", ...helix };
  return { kind: "special", trackType: base };
}

function trackTypeMatches(expected: number, actual: number | undefined): boolean {
  if (actual === undefined) return false;
  if (isStationTrack(expected) && isStationTrack(actual)) return true;
  return actual === expected;
}

interface PreviewTarget {
  x: number;
  y: number;
  z: number;
  direction: number;
  trackType: number;
  wantChainLift: boolean;
  wantInverted: boolean;
}

function previewMatches(
  preview: { valid: boolean; trackType: number; direction: number; x: number; y: number; z: number; chainLift: boolean; inverted?: boolean } | null | undefined,
  opts: PreviewTarget,
): boolean {
  if (!preview || !preview.valid) return false;
  return (
    preview.x === opts.x &&
    preview.y === opts.y &&
    preview.z === opts.z &&
    (preview.direction & 3) === opts.direction &&
    trackTypeMatches(opts.trackType, preview.trackType) &&
    preview.chainLift === opts.wantChainLift &&
    Boolean(preview.inverted) === opts.wantInverted
  );
}

function previewHeadMatches(
  preview: { valid: boolean; direction: number; x: number; y: number; z: number } | null | undefined,
  x: number,
  y: number,
  z: number,
  direction: number,
): boolean {
  return Boolean(preview && preview.valid && preview.x === x && preview.y === y && preview.z === z && (preview.direction & 3) === direction);
}

/**
 * Drives custom roller coaster drafting (`COASTER_BUILDER` station, piece-by-piece
 * track, undo/demolish, and entrance/exit huts) through OpenRCT2's native
 * `ride_construction` window using shared `UiOperator` + `WorldSight` cursor flows.
 *
 * Unsupported or mismatched steps fall back cleanly to `fallbackStep` + direct execution.
 */
export class UiCoasterBuilder {
  private readonly operator: UiOperator;
  private readonly client: IpcClient;
  private readonly fallbackStep: (step: BuildStep, ctx: BuildStepContext) => Promise<void>;
  private readonly note: (message: string) => void;
  private activeRideId: number | null = null;

  constructor(
    operator: UiOperator,
    client: IpcClient,
    fallbackStep: (step: BuildStep, ctx: BuildStepContext) => Promise<void>,
    note: (message: string) => void = () => {},
  ) {
    this.operator = operator;
    this.client = client;
    this.fallbackStep = fallbackStep;
    this.note = note;
  }

  async performSteps(
    steps: readonly BuildStep[],
    stopOnError: boolean,
    signal?: AbortSignal,
  ): Promise<ExecuteBatchResult> {
    const results: EngineActionResult[] = [];
    let completedCount = 0;
    const { engine, choreographer, sight } = this.operator;
    const view = new ConstructionView(engine, sight, this.client);
    let paths: UiBuild | null | undefined;
    try {
      await view.begin();
      for (let i = 0; i < steps.length; i++) {
        signal?.throwIfAborted();
        const step = steps[i]!;
        let outcome: FlowOutcome = null;

        if (this.operator.usable && COASTER_BUILDER_ACTIONS.has(step.call.action)) {
          outcome = await this.runStepFlow(step, view, signal);
        } else if (step.call.action === "footpathplace" && this.operator.usable && step.tile) {
          // Finishing a custom coaster supplies its huts and paths together.
          // Keep one Footpaths window for both the exit and queue.
          if (paths === undefined) {
            paths = await UiBuild.begin(engine, choreographer, this.client, {
              kind: "path", label: "Coaster access", site: step.tile, rotation: 0, baseZ: step.z ?? 0,
              footprint: steps.flatMap(s => s.tile ? [s.tile] : []), steps: [...steps],
              queueTiles: steps.filter(s => s.kind === "queue").length,
              exitTiles: steps.filter(s => s.kind === "path").length,
            }, this.note, signal);
          }
          if (paths) outcome = await paths.step(i, step.call, { index: i, total: steps.length, signal });
        }

        if (outcome === null) {
          if (COASTER_BUILDER_ACTIONS.has(step.call.action)) {
            await this.closeIfOpen(signal).catch(() => {});
          }
          await this.operator.engine.capture(false).catch(() => false);
          if (COASTER_BUILDER_ACTIONS.has(step.call.action)) {
            await engine.run(s => view.follow(step.call, s), signal);
          }
          await this.fallbackStep(step, { index: i, total: steps.length, signal });
          const direct = (await this.client.executeBatch([step.call], true)).results[0] ?? {
            ok: false,
            error: 1,
            cost: 0,
          };
          outcome = direct;
        }

        results.push(outcome);
        if (outcome.ok) {
          completedCount++;
        } else if (stopOnError) {
          break;
        }
      }
      return { results, completedCount };
    } catch (err) {
      await this.operator.dropEverything();
      throw err;
    } finally {
      try {
        await paths?.end();
      } finally {
        await view.restore(s => this.closeIfOpen(s));
      }
    }
  }

  private async runStepFlow(step: BuildStep, view: ConstructionView, signal?: AbortSignal): Promise<FlowOutcome> {
    try {
      return await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        return this.executeWindowStep(step, s, view);
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`${step.call.action}: not done through ride_construction (${err.message}); running directly.`);
      return null;
    }
  }

  async executeWindowStep(step: BuildStep, signal: AbortSignal, view: ConstructionView): Promise<FlowOutcome> {
    await view.follow(step.call, signal);
    switch (step.call.action) {
      case "mazesettrack":
        return this.runMazeStep(step, signal);
      case "trackplace":
        return this.runTrackPlace(step, signal, view);
      case "trackremove":
        return this.runTrackRemove(step, signal, view);
      case "rideentranceexitplace":
        return this.runHutPlace(step, signal);
      default:
        return null;
    }
  }

  private async closeIfOpen(signal?: AbortSignal): Promise<void> {
    if (await this.operator.inspect("ride_construction")) {
      await this.operator.close("ride_construction", undefined, signal);
    }
  }

  private async ensureOpen(rideId: number, signal: AbortSignal, forceReopen = false): Promise<void> {
    const op = this.operator;
    const state = await op.engine.uiState();
    const open = (await op.inspect("ride_construction")) !== null;
    if (open && !forceReopen && state?.construction?.ride === rideId) {
      op.trackWindow("ride_construction");
      this.activeRideId = rideId;
      return;
    }
    if (open) {
      await op.close("ride_construction", undefined, signal);
    }
    // Close any ride inspection window that would otherwise keep construction closed or cover the park.
    if (await op.inspect("ride", rideId)) {
      await op.close("ride", rideId, signal);
    }
    if (!(await op.engine.openWindow({ kind: "ride_construction", id: rideId }))) {
      throw new UiFlowError(`ride_construction window did not open for ride #${rideId}`);
    }
    op.trackWindow("ride_construction");
    await op.need("ride_construction window", () => op.inspect("ride_construction"), signal);
    await op.parkWindow("ride_construction", undefined, signal);
    this.activeRideId = rideId;
  }

  private async runMazeStep(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const { x, y, z, direction, isInitialPlacement, ride } = step.call.args;
    if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number" || typeof direction !== "number") return null;
    const ui = await op.engine.uiState();
    if (!ui?.construction || ui.construction.ride !== ride) return null;
    const mark = await op.engine.actionMark();
    if (isInitialPlacement) {
      await op.engine.setPlacement(z);
      try {
        const sight = await op.sight.sight({ x: x + 16, y: y + 16, z }, signal, { strict: false, reach: 16 });
        if (!sight.clear) return null;
        await op.clickAt(sight.at, signal);
      } finally {
        await op.engine.setPlacement(null);
      }
    } else {
      const key = ["maze_build","maze_move","maze_fill"][num(step.call.args.mode) ?? 0]!;
      if (ui.construction.state !== key) await op.click("ride_construction", undefined, key, signal);
      await op.click("ride_construction", undefined, `maze_${(direction + ui.rotation) & 3}`, signal);
    }
    const entry = await op.awaitAction(mark, "mazesettrack", signal,
      e => e.args.x === x && e.args.y === y && e.args.z === z);
    return entry ? resultOf(entry) : null;
  }

  private async runTrackPlace(step: BuildStep, signal: AbortSignal, view: ConstructionView): Promise<FlowOutcome> {
    const op = this.operator;
    const { args } = step.call;
    const rideId = num(args.ride);
    const x = num(args.x);
    const y = num(args.y);
    const z = num(args.z);
    const direction = num(args.direction);
    const trackType = num(args.trackType);
    const brakeSpeed = num(args.brakeSpeed) ?? 0;
    const wantInverted = ((num(args.trackPlaceFlags) ?? 0) & TrackPlaceFlag.INVERTED) !== 0;
    const wantChainLift = ((num(args.trackPlaceFlags) ?? 0) & TrackPlaceFlag.CHAIN_LIFT) !== 0;

    if (
      rideId === undefined ||
      x === undefined ||
      y === undefined ||
      z === undefined ||
      direction === undefined ||
      trackType === undefined
    ) {
      return null;
    }

    await this.ensureOpen(rideId, signal);
    const ui = await op.engine.uiState();
    const con = ui?.construction;
    if (!con) return null;

    if (con.placing || con.state === "place") {
      return this.placeInWorld(x, y, z, direction & 3, trackType, signal);
    }

    // Select the piece controls and verify the game's live ghost preview matches the planned call.
    let matched = await this.selectAndMatchPreview({
      x,
      y,
      z,
      direction: direction & 3,
      trackType,
      wantChainLift,
      wantInverted,
      brakeSpeed,
      signal,
    });
    if (!matched) {
      // Only reopen ride_construction if the construction head itself is pointing at a different tile/gap.
      const curPreview = (await op.engine.uiState())?.construction?.preview;
      if (!previewHeadMatches(curPreview, x, y, z, direction & 3)) {
        await this.ensureOpen(rideId, signal, true);
        const afterReopen = await op.engine.uiState();
        if (afterReopen?.construction?.placing || afterReopen?.construction?.state === "place") {
          return this.placeInWorld(x, y, z, direction & 3, trackType, signal);
        }
        matched = await this.selectAndMatchPreview({
          x,
          y,
          z,
          direction: direction & 3,
          trackType,
          wantChainLift,
          wantInverted,
          brakeSpeed,
          signal,
        });
      }
    }
    if (!matched) return null;

    // Frame the target piece in the viewport so the viewer watches the ghost piece snap into place.
    await op.choreographer.frameWorld({ x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z }, signal);
    await view.ensure(signal);

    if (!(await op.clickable("ride_construction", undefined, "construct"))) return null;
    const mark = await op.engine.actionMark();
    await op.click("ride_construction", undefined, "construct", signal);
    const entry = await op.awaitAction(
      mark,
      "trackplace",
      signal,
      (e) =>
        num(e.args.x) === x &&
        num(e.args.y) === y &&
        num(e.args.z) === z &&
        trackTypeMatches(trackType, num(e.args.trackType)),
    );
    return entry ? resultOf(entry) : null;
  }

  private async placeInWorld(
    x: number,
    y: number,
    z: number,
    direction: number,
    trackType: number,
    signal: AbortSignal,
  ): Promise<FlowOutcome> {
    const op = this.operator;
    await this.rotateConstructionTo(direction, signal);
    await op.engine.setPlacement(z);
    try {
      const target = { x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z };
      const sight = await op.sight.sight(target, signal, { strict: false, reach: 16 });
      if (!sight.clear) return null;
      const mark = await op.engine.actionMark();
      await op.clickAt(sight.at, signal);
      const entry = await op.awaitAction(
        mark,
        "trackplace",
        signal,
        (e) =>
          num(e.args.x) === x &&
          num(e.args.y) === y &&
          num(e.args.z) === z &&
          trackTypeMatches(trackType, num(e.args.trackType)),
      );
      return entry ? resultOf(entry) : null;
    } finally {
      await op.engine.setPlacement(null).catch(() => false);
    }
  }

  private async rotateConstructionTo(direction: number, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    for (let turn = 0; turn < 4; turn++) {
      const ui = await op.engine.uiState();
      const current = ui?.construction?.direction;
      if (current === undefined) throw new UiFlowError("ride_construction closed");
      if (current === (direction & 3)) return;
      if (!(await op.clickable("ride_construction", undefined, "rotate"))) {
        throw new UiFlowError("ride_construction rotate is not clickable");
      }
      await op.click("ride_construction", undefined, "rotate", signal);
      await op.need(
        "ride_construction direction change",
        async () => {
          const next = (await op.engine.uiState())?.construction?.direction;
          return next !== undefined && next !== current ? true : null;
        },
        signal,
      );
    }
    throw new UiFlowError(`ride_construction never reached direction ${direction}`);
  }

  private async tryClickControl(key: string, signal: AbortSignal): Promise<"pressed" | "clicked" | "unavailable"> {
    const widget = await this.operator.widget("ride_construction", undefined, key);
    if (!widget || !widget.onPage) return "unavailable";
    if (widget.isPressed === true) return "pressed";
    if (widget.isVisible !== true || widget.isDisabled === true) return "unavailable";
    await this.operator.click("ride_construction", undefined, key, signal);
    return "clicked";
  }

  private async clickControlsBestEffort(keys: readonly string[], signal: AbortSignal): Promise<void> {
    const settled = new Set<string>();
    for (let pass = 0; pass < 2; pass++) {
      let clickedAny = false;
      for (const key of keys) {
        if (settled.has(key)) continue;
        const status = await this.tryClickControl(key, signal);
        if (status === "pressed") {
          settled.add(key);
        } else if (status === "clicked") {
          settled.add(key);
          clickedAny = true;
        }
      }
      if (settled.size === keys.length || !clickedAny) break;
    }
  }

  private async selectAndMatchPreview(opts: PreviewTarget & {
    brakeSpeed: number;
    signal: AbortSignal;
  }): Promise<boolean> {
    const { trackType, wantChainLift, brakeSpeed, signal } = opts;
    const op = this.operator;
    const control = pieceControlFor(trackType);
    const curPreview = (await op.engine.uiState())?.construction?.preview;

    if (previewMatches(curPreview, opts)) {
      if (
        control.kind === "special" &&
        (control.trackType === TrackElemType.BRAKES ||
          control.trackType === TrackElemType.BOOSTER ||
          control.trackType === TrackElemType.BLOCK_BRAKES) &&
        brakeSpeed > 0
      ) {
        await this.adjustBrakeSpeed(brakeSpeed, signal);
      }
      return true;
    }

    const coverKey = uncoveredType(trackType) === trackType ? "open_track" : "covered_track";
    if (await op.clickable("ride_construction", undefined, coverKey)) {
      await op.setChecked("ride_construction", undefined, coverKey, true, signal);
    }
    if (control.kind === "station") {
      if (!curPreview || !isStationTrack(curPreview.trackType)) {
        if (!(await op.clickable("ride_construction", undefined, "special_track_dropdown"))) return false;
        const picked = await op.chooseFromDropdown(
          "ride_construction",
          undefined,
          "special_track_dropdown",
          { trackType: TrackElemType.END_STATION },
          signal,
        );
        if (!picked) return false;
      }
    } else if (control.kind === "normal") {
      await this.clickControlsBestEffort([control.dirKey, control.slopeKey, control.bankKey], signal);
      if (await op.clickable("ride_construction", undefined, "chain_lift")) {
        await op.setChecked("ride_construction", undefined, "chain_lift", wantChainLift, signal);
      }
    } else if (control.kind === "helix") {
      await this.clickControlsBestEffort(["level", control.dirKey, control.bankKey], signal);
      const beforeHelix = (await op.engine.uiState())?.construction?.preview;
      if (!trackTypeMatches(trackType, beforeHelix?.trackType)) {
        if (await op.clickable("ride_construction", undefined, control.helixSlopeKey)) {
          await op.click("ride_construction", undefined, control.helixSlopeKey, signal);
        }
      }
    } else {
      if (!curPreview?.valid || curPreview.trackType !== control.trackType) {
        if (!(await op.clickable("ride_construction", undefined, "special_track_dropdown"))) return false;
        const picked = await op.chooseFromDropdown(
          "ride_construction",
          undefined,
          "special_track_dropdown",
          { trackType: control.trackType },
          signal,
        );
        if (!picked) return false;
      }
      if (
        (control.trackType === TrackElemType.BRAKES ||
          control.trackType === TrackElemType.BOOSTER ||
          control.trackType === TrackElemType.BLOCK_BRAKES) &&
        brakeSpeed > 0
      ) {
        await this.adjustBrakeSpeed(brakeSpeed, signal);
      }
    }

    const matched = await op.engine.waitFor(
      async () => (previewMatches((await op.engine.uiState())?.construction?.preview, opts) ? true : null),
      400,
      signal,
    );
    return matched !== null;
  }

  private async adjustBrakeSpeed(targetSpeed: number, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    for (let i = 0; i < 16; i++) {
      const current = (await op.engine.uiState())?.construction?.brakeSpeed;
      if (current === undefined || current === targetSpeed) return;
      const key = current < targetSpeed ? "speed_up" : "speed_down";
      if (!(await op.clickable("ride_construction", undefined, key))) return;
      await op.click("ride_construction", undefined, key, signal);
      await op.engine.wait(MOTOR_TIMING.quickPressMs, signal);
      const after = (await op.engine.uiState())?.construction?.brakeSpeed;
      if (after === current) return;
    }
  }

  private async runTrackRemove(step: BuildStep, signal: AbortSignal, view: ConstructionView): Promise<FlowOutcome> {
    const op = this.operator;
    const { args } = step.call;
    const x = num(args.x);
    const y = num(args.y);
    const z = num(args.z);
    const trackType = num(args.trackType);
    const head = step.undoHead;
    if (!head || x === undefined || y === undefined || z === undefined) return null;

    await this.ensureOpen(head.rideId, signal);
    await view.ensure(signal);
    // Reopening a closed loop can select a station piece. Demolish acts
    // on that selection, regardless of which tile the camera is showing.
    // Fall back to the exact trackremove call unless the head is verified.
    const con = (await op.engine.uiState())?.construction;
    if (con?.ride !== head.rideId || con.state !== "front" ||
        !previewHeadMatches(con.preview, head.x, head.y, head.z, head.direction & 3)) return null;
    if (!(await op.clickable("ride_construction", undefined, "demolish"))) return null;

    await op.choreographer.frameWorld({ x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z }, signal);
    const mark = await op.engine.actionMark();
    await op.click("ride_construction", undefined, "demolish", signal);
    const entry = await op.awaitAction(
      mark,
      "trackremove",
      signal,
      (e) =>
        num(e.args.x) === x &&
        num(e.args.y) === y &&
        num(e.args.z) === z &&
        (trackType === undefined || trackTypeMatches(trackType, num(e.args.trackType))),
    );
    return entry ? resultOf(entry) : null;
  }

  private async runHutPlace(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const { args } = step.call;
    const rideId = num(args.ride) ?? this.activeRideId;
    const x = num(args.x);
    const y = num(args.y);
    const z = step.z;
    const direction = num(args.direction);
    const isExit = args.isExit === true;
    if (direction === undefined || rideId === undefined || rideId === null || x === undefined || y === undefined || z === undefined) return null;

    await this.ensureOpen(rideId, signal);
    const key = isExit ? "exit" : "entrance";
    if (!(await op.clickable("ride_construction", undefined, key))) return null;

    const wantedHut = isExit ? "exit" : "entrance";
    if ((await op.engine.uiState())?.construction?.hut !== wantedHut) {
      await op.click("ride_construction", undefined, key, signal);
      await op.need(
        `${key} hut tool`,
        async () => ((await op.engine.uiState())?.construction?.hut === wantedHut ? true : null),
        signal,
      );
    }

    await op.engine.setPlacement(z);
    try {
      const target = hutTarget(x, y, z, direction);
      // Offset searches can cross the station at low zoom and place a
      // valid door on the opposite bank. Rotate instead of shifting the aim.
      const sight = await op.sight.sight(target, signal);
      if (!sight.clear) return null;
      const mark = await op.engine.actionMark();
      await op.clickAt(sight.at, signal, async () => {
        const ride = (await this.client.getRides()).find(r => r.id === rideId);
        const station = ride?.stations.find(s => (s.stationIndex ?? 0) === args.station);
        const preview = station?.[key];
        return !!station && (!preview || (preview.x === x && preview.y === y && preview.z === z &&
          preview.direction === direction));
      });
      const entry = await op.awaitAction(
        mark,
        "rideentranceexitplace",
        signal,
        (e) =>
          num(e.args.ride) === rideId &&
          num(e.args.station) === num(args.station) &&
          num(e.args.direction) === direction &&
          num(e.args.x) === x &&
          num(e.args.y) === y &&
          (e.args.isExit === true) === isExit,
      );
      return entry ? resultOf(entry) : null;
    } finally {
      await op.engine.setPlacement(null).catch(() => false);
    }
  }
}

export type { EngineActionCall };
