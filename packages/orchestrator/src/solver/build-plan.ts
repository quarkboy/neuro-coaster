import {
  boundsOfTiles,
  type EngineActionCall,
  type TileRect,
  type TileXY,
} from "@neuro-coaster/protocol";
import { buildRideAppearanceSteps, siteColorSeed, type ColorTheme } from "./color-themes.ts";
import type { Diversion } from "./path-diversion.ts";
import type { TrackHead } from "./track-walker.ts";

/**
 * A build expressed as data: the ordered `GameAction`s that realise it, each
 * tagged with what it is and where it happens.
 *
 * Planners (pure, no OpenRCT2 runtime) produce plans; the director's build
 * executor runs them; the stage decides how each step looks on stream. Keeping
 * the three apart is what lets a choreographer walk a cursor through the same
 * steps the engine executes.
 */

export type BuildStepKind =
  | "track"
  | "demolish"
  | "entrance"
  | "exit"
  | "path"
  | "queue"
  | "configure"
  | "open"
  // Landscaping (see `area-plan.ts`):
  | "furnish"
  | "scenery"
  | "terrain"
  | "water"
  | "paint";

export interface BuildStep {
  kind: BuildStepKind;
  /** Native demolition must be at this draft's open end before it can remove the preceding piece. */
  undoHead?: TrackHead & { rideId: number };
  /** Tile the step happens on; absent for steps with no location (price, name, open). */
  tile?: TileXY;
  /** World Z of the step, when it has a location. */
  z?: number;
  /** The action to run. When `usesRide` is set the executor fills in `args.ride`. */
  call: EngineActionCall;
  usesRide: boolean;
  /** The build goes on without it when the game refuses it. */
  optional?: boolean;
}

export type BuildPlanKind = "stall" | "flat_ride" | "td6_coaster" | "custom_ride" | "transport_ride" | "path";

export interface BuildPlan {
  diversion?: Diversion;
  kind: BuildPlanKind;
  /** Default display name (ride object or track design name). */
  label: string;
  site: TileXY;
  rotation: number;
  baseZ: number;
  /** Every tile the build occupies, including entrance/exit huts and new paths. */
  footprint: TileXY[];
  /** Track heights for preserving vegetation beneath saved designs. */
  trackIntervals?: Map<string, Array<{ lowZ: number; highZ: number }>>;
  /** Present when the build creates a ride; the executor creates it first. */
  ride?: { rideType: number; rideObject: number };
  /** Present when the ride is a saved track design, under the name the game lists it by. */
  design?: { name: string };
  steps: BuildStep[];
  queueTiles: number;
  exitTiles: number;
}

const SPATIAL_KINDS: ReadonlySet<BuildStepKind> = new Set([
  "track",
  "demolish",
  "entrance",
  "exit",
  "path",
  "queue",
  "furnish",
  "scenery",
  "terrain",
  "water",
  "paint",
]);

export function isSpatialStep(step: BuildStep): boolean {
  return SPATIAL_KINDS.has(step.kind);
}

/** Tile rectangle the plan depends on, padded so adjacent edits count as touching it. */
export function planBounds(plan: BuildPlan, pad = 1): TileRect {
  return (
    boundsOfTiles(plan.footprint, pad) ?? {
      x0: plan.site.x - pad,
      y0: plan.site.y - pad,
      x1: plan.site.x + pad,
      y1: plan.site.y + pad,
    }
  );
}

/** Resolves a step to a concrete call for the created ride. */
export function bindStep(step: BuildStep, rideId: number | undefined): EngineActionCall {
  if (!step.usesRide) return step.call;
  return { action: step.call.action, args: { ...step.call.args, ride: rideId } };
}

/**
 * Applies the name and price chosen at commit time. Returns a new plan; the
 * stored proposal plan stays reusable.
 */
export function withRideOptions(
  plan: BuildPlan,
  opts: { name?: string; priceTenths?: number; colorTheme?: ColorTheme },
): BuildPlan {
  if (!plan.ride || (opts.name === undefined && opts.priceTenths === undefined && opts.colorTheme === undefined)) {
    return plan;
  }
  const steps: BuildStep[] = [];
  let named = false;
  for (const step of plan.steps) {
    if (step.call.action === "ridesetname") {
      named = true;
      steps.push(opts.name ? { ...step, call: { ...step.call, args: { ...step.call.args, name: opts.name } } } : step);
      continue;
    }
    if (step.call.action === "ridesetprice") {
      if (!named && opts.name) {
        steps.push(optionalStep("ridesetname", { name: opts.name }));
        named = true;
      }
      steps.push(
        opts.priceTenths !== undefined
          ? { ...step, call: { ...step.call, args: { ...step.call.args, price: opts.priceTenths } } }
          : step,
      );
      continue;
    }
    steps.push(step);
  }
  if (opts.colorTheme !== undefined) {
    const themeSteps = buildRideAppearanceSteps(opts.colorTheme, siteColorSeed(plan.site));
    const openIdx = steps.findIndex((s) => s.kind === "open");
    if (openIdx >= 0) {
      steps.splice(openIdx, 0, ...themeSteps);
    } else {
      steps.push(...themeSteps);
    }
  }
  return { ...plan, label: opts.name ?? plan.label, steps };
}

export function configureStep(action: string, args: Record<string, unknown>): BuildStep {
  return { kind: "configure", call: { action, args }, usesRide: true };
}

export function optionalStep(action: string, args: Record<string, unknown>): BuildStep {
  return { ...configureStep(action, args), optional: true };
}
