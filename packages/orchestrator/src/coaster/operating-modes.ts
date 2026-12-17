import { isStationLaunchMode, RideMode, type CoasterRideSpec } from "@neuro-coaster/protocol";
import { shuttleSettings } from "./special-layouts.ts";

export type CoasterModeName = "continuous_circuit" | "powered_launch" | "reverse_incline";

export interface CoasterTuneOptions {
  liftSpeedMph?: number;
  launchSpeedMph?: number;
  trains?: number;
  carsPerTrain?: number;
  mode?: CoasterModeName;
}

/** The game stores launch speeds in units of 9/4 mph, and its ride window shows mph. */
export const launchSpeedToMph = (speed: number): number => Math.floor(speed * 9 / 4);

/** The ride's nearest launch speed setting to a speed in mph. */
export function launchSpeedFromMph(mph: number, spec: CoasterRideSpec): number {
  return clampLaunchSpeed(Math.round(mph * 4 / 9), spec);
}

/** The launch speed setting the engine gives a new ride (RideCreateAction). */
export const createdLaunchSpeed = (spec: CoasterRideSpec): number =>
  Math.floor((spec.launchSpeedMin * 3 + spec.launchSpeedMax) / 4);

/** The launch speed setting a draft starts with. */
export function startingLaunchSpeed(spec: CoasterRideSpec): number {
  return shuttleSettings(spec)?.speed ??
    (isStationLaunchMode(spec.defaultMode) ? clampLaunchSpeed(22, spec) : createdLaunchSpeed(spec));
}

function clampLaunchSpeed(speed: number, spec: CoasterRideSpec): number {
  return Math.max(spec.launchSpeedMin, Math.min(spec.launchSpeedMax, speed));
}

export function modeToRideModeCode(mode: CoasterModeName, spec: CoasterRideSpec): number | null {
  const launch = shuttleSettings(spec);
  if (launch) return mode === "powered_launch" ? launch.mode : null;
  const supported = new Set(spec.modes);
  if (mode === "continuous_circuit") {
    if (supported.has(RideMode.CONTINUOUS_CIRCUIT)) return RideMode.CONTINUOUS_CIRCUIT;
    if (supported.has(RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED)) {
      return RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED;
    }
    return null;
  }
  if (mode === "reverse_incline") {
    return supported.has(RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE)
      ? RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE
      : null;
  }
  for (const cand of [
    RideMode.POWERED_LAUNCH_PASSTHROUGH,
    RideMode.POWERED_LAUNCH,
    RideMode.LIM_POWERED_LAUNCH,
    RideMode.POWERED_LAUNCH_BLOCK_SECTIONED,
  ]) {
    if (supported.has(cand)) return cand;
  }
  return null;
}

export function rideModeCodeToName(code: number): CoasterModeName {
  if (code === RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE) return "reverse_incline";
  return isStationLaunchMode(code) ? "powered_launch" : "continuous_circuit";
}
