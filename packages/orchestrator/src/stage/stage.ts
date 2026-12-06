import type { CameraFocusParams, TileXY } from "@neuro-coaster/protocol";
import type { BuildStep } from "../solver/build-plan.ts";

export type FocusSource = "manual" | "auto";

export interface BuildStepContext {
  index: number;
  total: number;
  signal?: AbortSignal;
}

/**
 * Everything the viewer sees that is not game state: camera, tile highlight
 * and the pace at which build steps appear.
 *
 * It is the single owner of those three. The engine and directors say what
 * should be shown; the stage decides how and how fast. Headless runs use a
 * stage that does nothing, the Phase 1 GUI uses `ViewportStage`, and the
 * Phase 1.5 motor (virtual cursor, native windows, `motorSpeed`) is another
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
   * Marks the stage as busy with something scripted (an open placement menu,
   * a build in progress). Auto-panning stays off until every hold is released.
   */
  hold(reason: string): () => void;

  /** Whether the auto-director may move the camera right now. */
  canAutoPan(): boolean;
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
  private readonly holds = new Set<symbol>();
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

  hold(_reason: string): () => void {
    const token = Symbol(_reason);
    this.holds.add(token);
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
