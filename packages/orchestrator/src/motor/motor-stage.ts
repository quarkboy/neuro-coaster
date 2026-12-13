import {
  TILE_SIZE,
  tileToWorld,
  type CameraFocusParams,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type MotorCursor,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { isSpatialStep, type BuildPlan, type BuildStep, type BuildStepKind } from "../solver/build-plan.ts";
import { BaseStage, type BuildStepContext, type FocusSource, type RideInspectPage, type StagedBuild } from "../stage/stage.ts";
import { clampToPark, ViewportStage, type ViewportStageOptions } from "../stage/viewport-stage.ts";
import { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import type { Rng } from "./trajectories.ts";
import { UiBuild } from "./ui-builder.ts";
import { COASTER_BUILDER_ACTIONS, UiCoasterBuilder } from "./ui-coaster-builder.ts";
import { UiLandscaping } from "./ui-landscaping.ts";
import { UiManagement } from "./ui-management.ts";
import { UiOperator } from "./ui-operator.ts";

export interface MotorStageOptions extends ViewportStageOptions {
  rng?: Rng;
  /** Told when a build stops using the game's windows and why. */
  onNote?: (message: string) => void;
}

/** Tool cursor shown while each kind of build step is clicked into place. */
const STEP_CURSORS: Partial<Record<BuildStepKind, MotorCursor>> = {
  track: "house_down",
  demolish: "bulldozer",
  entrance: "entrance_down",
  exit: "entrance_down",
  path: "path_down",
  queue: "path_down",
  furnish: "bench_down",
  scenery: "tree_down",
  terrain: "dig_down",
  water: "water_down",
  paint: "paint_down",
};

/** Steps laid in long runs; they are clicked without a hover pause in between. */
const QUICK_STEPS: ReadonlySet<BuildStepKind> = new Set(["track", "demolish", "path", "queue", "furnish", "scenery"]);

/** How long an auto-director pan glides, at speed 1. */
const AUTO_PAN_MS = 1200;
const MANUAL_PAN_MS = 700;

/**
 * The stage for the patched GUI: camera moves glide, and builds are carried
 * out through the game's own construction windows with real clicks
 * (`UiBuild`). A step the windows cannot do is walked to and clicked by the
 * cursor for show, and then executed by the caller.
 *
 * It falls back to `ViewportStage` whenever the game has no motor
 * (stock build), so the same session works with either binary. At
 * `motorSpeed` 0 it reports itself `instant` and builds are batched as in
 * headless runs.
 */
export class MotorStage extends BaseStage {
  private readonly client: IpcClient;
  private readonly engine: MotorEngine;
  private readonly choreographer: Choreographer;
  private readonly fallback: ViewportStage;
  private readonly getParkBounds: NonNullable<ViewportStageOptions["getParkBounds"]>;
  private readonly onNote: (message: string) => void;
  private readonly management: UiManagement;
  private readonly landscaping: UiLandscaping;
  private readonly coaster: UiCoasterBuilder;

  constructor(client: IpcClient, engine: MotorEngine, options: MotorStageOptions = {}) {
    super(options);
    this.client = client;
    this.engine = engine;
    this.choreographer = new Choreographer(engine, options.rng);
    this.fallback = new ViewportStage(client, options);
    this.getParkBounds = options.getParkBounds ?? (() => null);
    this.onNote = options.onNote ?? (() => {});
    const operator = new UiOperator(engine, this.choreographer);
    this.management = new UiManagement(operator, client, this.onNote);
    this.landscaping = new UiLandscaping(
      operator,
      client,
      (step, ctx) => this.presentBuildStep(step, ctx),
      this.onNote,
    );
    this.coaster = new UiCoasterBuilder(
      operator,
      client,
      (step, ctx) => this.presentBuildStep(step, ctx),
      this.onNote,
    );
  }

  get instant(): boolean {
    return this.engine.speed === 0;
  }

  setHighlight(tiles: TileXY[]): Promise<void> {
    return this.fallback.setHighlight(tiles);
  }

  protected async moveCamera(target: CameraFocusParams, source: FocusSource): Promise<void> {
    // Zoom and rotation changes have no glide yet; they go through the plain camera call.
    if (!this.engine.animating || target.zoom !== undefined || target.rotation !== undefined) {
      await this.fallback.focus(target, source);
      return;
    }
    const clamped = clampToPark(target, this.getParkBounds());
    const durationMs = (source === "auto" ? AUTO_PAN_MS : MANUAL_PAN_MS) / this.engine.speed;
    await this.engine.run((signal) =>
      this.engine.pan(
        { x: clamped.x, y: clamped.y, ...(clamped.z !== undefined ? { z: clamped.z } : {}) },
        durationMs,
        signal,
        source === "auto" ? "ease_in_out" : "minimum_jerk",
      ),
    );
  }

  /**
   * Management actions are clicked through the game's windows when the build
   * can do that, and run directly otherwise (stock build, `motorSpeed` 0).
   */
  async performActions(calls: EngineActionCall[], stopOnError: boolean, signal?: AbortSignal, progress?: (detail: string) => void): Promise<ExecuteBatchResult> {
    if (this.instant || !this.management.active) return this.client.executeBatch(calls, stopOnError);
    const release = this.hold("management");
    try {
      return await this.management.perform(calls, stopOnError, signal, progress);
    } finally {
      release();
    }
  }

  settle(): Promise<void> {
    return this.management.settle();
  }

  async dismissStartupWindows(signal?: AbortSignal): Promise<void> {
    if (!this.engine.available) return;
    const release = this.hold("startup");
    try {
      await this.engine.run(async (s) => {
        if (!(await this.engine.inspectWindow("park"))) return;
        const captured = this.engine.canCapture && this.engine.animating ? await this.engine.capture(true) : false;
        try {
          await this.choreographer.closeWindow("park", undefined, s);
        } finally {
          if (captured) await this.engine.capture(false).catch(() => false);
        }
      }, signal);
    } catch {
      if (await this.engine.inspectWindow("park").catch(() => null)) {
        await this.engine.closeWindow("park").catch(() => false);
      }
    } finally {
      release();
    }
  }

  async performAreaSteps(
    steps: readonly BuildStep[],
    stopOnError: boolean,
    signal?: AbortSignal,
    checkpoint?: (index: number) => void,
  ): Promise<ExecuteBatchResult> {
    if (this.instant || !this.management.active) {
      const results: EngineActionResult[] = [];
      let completedCount = 0;
      for (let i = 0; i < steps.length; i++) {
        checkpoint?.(i);
        const step = steps[i]!;
        await this.presentBuildStep(step, { index: i, total: steps.length, signal });
        const res = (await this.client.executeBatch([step.call], true)).results[0] ?? {
          ok: false,
          error: 1,
          cost: 0,
        };
        results.push(res);
        if (res.ok) completedCount++;
        else if (stopOnError) break;
      }
      return { results, completedCount };
    }
    const hasCoaster = steps.some((s) => COASTER_BUILDER_ACTIONS.has(s.call.action)) ||
      steps.every(s => s.call.action === "footpathplace");
    const release = this.hold(hasCoaster ? "coaster builder" : "landscaping");
    try {
      if (hasCoaster) {
        return await this.coaster.performSteps(steps, stopOnError, signal);
      }
      return await this.landscaping.performSteps(steps, stopOnError, signal, checkpoint);
    } finally {
      release();
    }
  }

  async inspectRide(
    rideId: number,
    page: RideInspectPage = "measurements",
    holdMs = 1400,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.instant || !this.management.active) return;
    const release = this.hold("ride inspection");
    try {
      await this.management.inspectRideWindow(rideId, page, holdMs, signal);
    } finally {
      release();
    }
  }

  async beginBuild(plan: BuildPlan, signal?: AbortSignal): Promise<StagedBuild | null> {
    if (this.instant) return null;
    // A build needs the screen to itself.
    await this.management.settle();
    await this.fallback.setHighlight([]);
    const build = await UiBuild.begin(this.engine, this.choreographer, this.client, plan, this.onNote, signal);
    if (build && (plan.kind === "custom_ride" || plan.kind === "transport_ride")) {
      build.construction = this.coaster;
    }
    if (build && plan.ride && this.management.active) build.settings = this.management;
    return build;
  }

  async presentBuildStep(step: BuildStep, ctx: BuildStepContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (this.instant) return;
    // These clicks are for show; with the pointer captured they would be real ones.
    await this.engine.capture(false);
    if (!this.engine.available) {
      await this.fallback.presentBuildStep(step, ctx);
      return;
    }
    const tile = step.tile;
    const cursor = STEP_CURSORS[step.kind];
    if (!tile || !cursor || !isSpatialStep(step)) return;

    await this.fallback.setHighlight([tile]);
    const point = {
      x: tileToWorld(tile.x) + TILE_SIZE / 2,
      y: tileToWorld(tile.y) + TILE_SIZE / 2,
      z: step.z ?? 0,
    };
    await this.engine.run(
      (signal) => this.choreographer.clickWorld(point, cursor, { quick: QUICK_STEPS.has(step.kind) }, signal),
      ctx.signal,
    );
  }
}
