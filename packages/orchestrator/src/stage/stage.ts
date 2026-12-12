import type {
  CameraFocusParams,
  EngineActionCall,
  EngineActionResult,
  ExecuteBatchResult,
  TileXY,
} from "@neuro-coaster/protocol";
import type { BuildPlan, BuildStep } from "../solver/build-plan.ts";

export type FocusSource = "manual" | "auto";
export type RideInspectPage = "main" | "colour" | "measurements";

/**
 * Why the stage is held: something is being carried out on it (`scripted`),
 * or it is showing something while Neuro makes up her mind (`waiting`).
 */
export type HoldKind = "scripted" | "waiting";

export interface BuildStepContext {
  index: number;
  total: number;
  signal?: AbortSignal;
}

/**
 * A build the stage carries out itself, through the game's own windows,
 * instead of only illustrating actions the executor runs.
 */
export interface StagedBuild {
  /** The ride the windows created, when the plan has one and they got that far. */
  readonly rideId: number | undefined;
  /** What the stage's own clicks have cost so far (tenths of a dollar), `step` results aside. */
  readonly cost: number;
  /** Indexes of plan steps that are already built. */
  readonly done: ReadonlySet<number>;
  /**
   * Carries out one step. Returns its result, or null to leave the step to
   * the executor (which then presents it and runs `call` as usual).
   */
  step(index: number, call: EngineActionCall, ctx: BuildStepContext): Promise<EngineActionResult | null>;
  /** Tidies up. Always called, whether the build succeeded or not. */
  end(): Promise<void>;
}

/**
 * Everything the viewer sees that is not game state: camera, tile highlight
 * and the pace at which build steps appear.
 *
 * It is the single owner of those three. The engine and directors say what
 * should be shown; the stage decides how and how fast. Headless runs use a
 * stage that does nothing, the stock GUI uses `ViewportStage`, and the
 * motor (virtual cursor, native windows, `motorSpeed`) is another
 * implementation of this interface rather than a parallel mechanism.
 */
export interface Stage {
  /** True when nothing is paced or drawn (headless, bench). Callers may batch freely. */
  readonly instant: boolean;

  /** Moves the camera. Anything not `auto` counts as deliberate and pauses auto-panning. */
  focus(target: CameraFocusParams, source?: FocusSource): Promise<void>;

  /** Replaces the highlighted tiles; an empty list clears the overlay. */
  setHighlight(tiles: TileXY[]): Promise<void>;

  /**
   * Called before each build step executes; resolves when the step may run.
   * Rejects with the signal's reason if aborted while waiting.
   */
  presentBuildStep(step: BuildStep, ctx: BuildStepContext): Promise<void>;

  /**
   * Offers the stage a whole build before the executor starts on it. A stage
   * that can drive the game's windows returns a `StagedBuild`; the others
   * leave this out or return null and only get `presentBuildStep` calls.
   */
  beginBuild?(plan: BuildPlan, signal?: AbortSignal): Promise<StagedBuild | null>;

  /**
   * Carries out management actions (prices, staff, loans, research, ...) in
   * view of the audience, where the stage knows how: through the game's own
   * windows. Same contract as `execute_batch`; whatever the stage cannot
   * show it runs directly. A stage without this leaves the calls to the
   * caller. Windows it opens stay open until `settle`.
   */
  performActions?(calls: EngineActionCall[], stopOnError: boolean, signal?: AbortSignal, progress?: (detail: string) => void): Promise<ExecuteBatchResult>;

  /** Ends a scene of `performActions` calls: puts away what they left on screen. */
  settle?(): Promise<void>;

  /** Closes scenario-startup windows (such as the Park Objective window) before play begins. */
  dismissStartupWindows?(signal?: AbortSignal): Promise<void>;

  /**
   * Executes staged landscaping / drafting steps through native windows when
   * possible, falling back to `presentBuildStep` + direct actions per step.
   */
  performAreaSteps?(
    steps: readonly BuildStep[],
    stopOnError: boolean,
    signal?: AbortSignal,
    checkpoint?: (index: number) => void,
  ): Promise<ExecuteBatchResult>;

  /** Opens a ride window on a chosen tab (`main`, `colour`, or `measurements`) for the audience. */
  inspectRide?(rideId: number, page?: RideInspectPage, holdMs?: number, signal?: AbortSignal): Promise<void>;

  /**
   * Marks the stage as busy with something scripted (an open placement menu,
   * a build in progress). Auto-panning stays off until every hold is released.
   */
  hold(reason: string, kind?: HoldKind): () => void;

  /** Whether the auto-director may move the camera right now. */
  canAutoPan(): boolean;

  /**
   * Whether idle presence may move the cursor: nothing is being carried out.
   * Unlike auto-panning this stays allowed while a menu waits for an answer,
   * which is exactly when there is thinking time to fill.
   */
  canIdle(): boolean;
}

export interface StageTimingOptions {
  /** How long a deliberate focus suppresses auto-panning. */
  manualCooldownMs?: number;
  now?: () => number;
}

/** Hold and cooldown bookkeeping shared by every stage. */
export abstract class BaseStage implements Stage {
  abstract readonly instant: boolean;

  private readonly manualCooldownMs: number;
  private readonly now: () => number;
  private readonly holds = new Map<symbol, HoldKind>();
  private lastManualFocusAt = -Infinity;

  constructor(options: StageTimingOptions = {}) {
    this.manualCooldownMs = options.manualCooldownMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  async focus(target: CameraFocusParams, source: FocusSource = "manual"): Promise<void> {
    if (source !== "auto") {
      this.lastManualFocusAt = this.now();
    }
    await this.moveCamera(target, source);
  }

  hold(_reason: string, kind: HoldKind = "scripted"): () => void {
    const token = Symbol(_reason);
    this.holds.set(token, kind);
    return () => {
      // Leaving a scripted sequence should not be followed by an instant auto-pan.
      if (this.holds.delete(token)) {
        this.lastManualFocusAt = this.now();
      }
    };
  }

  canAutoPan(): boolean {
    return this.holds.size === 0 && this.now() - this.lastManualFocusAt >= this.manualCooldownMs;
  }

  canIdle(): boolean {
    for (const kind of this.holds.values()) {
      if (kind === "scripted") return false;
    }
    return true;
  }

  abstract setHighlight(tiles: TileXY[]): Promise<void>;
  abstract presentBuildStep(step: BuildStep, ctx: BuildStepContext): Promise<void>;
  protected abstract moveCamera(target: CameraFocusParams, source: FocusSource): Promise<void>;
}

/** No visuals, no waiting: headless sessions, the benchmark and unit tests. */
export class HeadlessStage extends BaseStage {
  readonly instant = true;

  async setHighlight(_tiles: TileXY[]): Promise<void> {}
  async presentBuildStep(_step: BuildStep, _ctx: BuildStepContext): Promise<void> {}
  protected async moveCamera(_target: CameraFocusParams, _source: FocusSource): Promise<void> {}
}
