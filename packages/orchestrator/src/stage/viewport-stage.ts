import {
  tileToWorld,
  type CameraFocusParams,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { isSpatialStep, type BuildStep } from "../solver/build-plan.ts";
import type { TileBounds } from "../world/tile-grid.ts";
import { BaseStage, type BuildStepContext, type FocusSource, type StageTimingOptions } from "./stage.ts";

export interface ViewportStageOptions extends StageTimingOptions {
  /** Owned-land bounds used to keep the camera inside the park; null when unknown. */
  getParkBounds?: () => TileBounds | null;
  /** Wall-clock budget a whole build is spread over. */
  buildDurationMs?: number;
  minStepMs?: number;
  maxStepMs?: number;
}

/**
 * Phase 1 GUI stage: pans the native viewport, highlights the tile being
 * built, and spaces build steps out so a ride goes up over a few seconds.
 */
export class ViewportStage extends BaseStage {
  readonly instant = false;

  private readonly client: IpcClient;
  private readonly getParkBounds: () => TileBounds | null;
  private readonly buildDurationMs: number;
  private readonly minStepMs: number;
  private readonly maxStepMs: number;

  constructor(client: IpcClient, options: ViewportStageOptions = {}) {
    super(options);
    this.client = client;
    this.getParkBounds = options.getParkBounds ?? (() => null);
    this.buildDurationMs = options.buildDurationMs ?? 3200;
    this.minStepMs = options.minStepMs ?? 45;
    this.maxStepMs = options.maxStepMs ?? 130;
  }

  protected async moveCamera(target: CameraFocusParams, _source: FocusSource): Promise<void> {
    await this.client.focusCamera(clampToPark(target, this.getParkBounds()));
  }

  async setHighlight(tiles: TileXY[]): Promise<void> {
    await this.client.setHighlight(tiles);
  }

  async presentBuildStep(step: BuildStep, ctx: BuildStepContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (!step.tile || !isSpatialStep(step)) {
      return;
    }
    await this.client.setHighlight([step.tile]);
    const delay = Math.min(
      this.maxStepMs,
      Math.max(this.minStepMs, Math.floor(this.buildDurationMs / Math.max(1, ctx.total))),
    );
    await sleep(delay, ctx.signal);
  }

}

/** Keeps a camera target inside the owned land; unchanged when the bounds are unknown. */
export function clampToPark(target: CameraFocusParams, bounds: TileBounds | null): CameraFocusParams {
  if (!bounds) return target;
  return {
    ...target,
    x: Math.max(tileToWorld(bounds.minX), Math.min(tileToWorld(bounds.maxX), target.x)),
    y: Math.max(tileToWorld(bounds.minY), Math.min(tileToWorld(bounds.maxY), target.y)),
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
