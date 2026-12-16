import { shuttleSettings } from "./special-layouts.ts";
import { isStationLaunchMode } from "../solver/ride-operations.ts";
import { RideMode, type CoasterRideSpec } from "@neuro-coaster/protocol";

export type CoasterModeName = "continuous_circuit" | "powered_launch" | "reverse_incline";

export interface CoasterTuneOptions {
  liftSpeedMph?: number;
  launchSpeedMph?: number;
  trains?: number;
  carsPerTrain?: number;
  mode?: CoasterModeName;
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
