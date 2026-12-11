import { worldToTile, type CameraFocusParams, type EngineActionCall, type TileXY } from "@neuro-coaster/protocol";
import type { BuildStep, BuildStepKind } from "./build-plan.ts";

/**
 * A landscaping job expressed as data: edits to an area of the park that do
 * not belong to a ride (path furniture, scenery, terrain). Every planner of
 * such work returns this shape, so one runner can budget, stage and execute
 * all of them.
 */
export interface AreaPlan {
  /** The edits, in order. Each is dry-run first; only what the budget covers is executed. */
  steps: BuildStep[];
  /**
   * Steps that only make sense once `steps` have run, and can only be
   * dry-run then (flooding a lake after digging it).
   */
  followUpSteps: BuildStep[];
  /**
   * How many consecutive steps form one item that is done whole or not at
   * all (2 for "remove the broken bench, place a new one").
   */
  groupSize: number;
  focus: CameraFocusParams;
  /** Tiles the job touches, for highlighting. */
  tiles: TileXY[];
  /** What the area is called in messages. */
  label: string;
  /** Why there is nothing to do, when `steps` is empty. */
  missingReason?: string;
}

/** One landscaping edit on a tile. `z` matters only to how the cursor is drawn. */
export function areaStep(kind: BuildStepKind, tile: TileXY, call: EngineActionCall, z?: number): BuildStep {
  return { kind, tile, ...(z !== undefined ? { z } : {}), call, usesRide: false };
}

/** An edit covering a rectangle, shown at the tile under world point (`x`, `y`). */
export function areaStepAtWorld(kind: BuildStepKind, x: number, y: number, call: EngineActionCall): BuildStep {
  return areaStep(kind, { x: worldToTile(x), y: worldToTile(y) }, call);
}

/** A plan with nothing to do, and why. */
export function emptyAreaPlan(label: string, focus: CameraFocusParams, missingReason: string): AreaPlan {
  return { steps: [], followUpSteps: [], groupSize: 1, focus, tiles: [], label, missingReason };
}
