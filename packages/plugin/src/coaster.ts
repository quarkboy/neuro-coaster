import type {
  CoasterCapabilitiesResult,
  CoasterExportTd6Params,
  CoasterExportTd6Result,
  CoasterRideSpec,
  CoasterRideSpecParams,
  CoasterRideSpecResult,
  CoasterSimRequest,
  CoasterSimResult,
} from "@neuro-coaster/protocol";
import { BadParamsError } from "./errors.ts";

interface NeuroCoasterBinding {
  readonly version: number;
  getRideSpec(rideType: number, rideObject?: number): CoasterRideSpec | null;
  simulate(request: CoasterSimRequest): CoasterSimResult;
  exportTd6(rideId: number, filePath: string): CoasterExportTd6Result;
}

/** `kNeuroCoasterApiVersion` in the native patch. A build with another version counts as unpatched. */
const SUPPORTED_VERSION = 2;

function getCoasterBinding(): NeuroCoasterBinding | null {
  const binding = (globalThis as { neuroCoaster?: NeuroCoasterBinding }).neuroCoaster;
  return binding?.version === SUPPORTED_VERSION ? binding : null;
}

export function coasterCapabilities(): CoasterCapabilitiesResult {
  const binding = getCoasterBinding();
  if (!binding) {
    return { available: false, reason: "unpatched" };
  }
  return { available: true, version: binding.version };
}

export function coasterRideSpec(params: Partial<CoasterRideSpecParams>): CoasterRideSpecResult {
  if (typeof params.rideType !== "number" || !Number.isInteger(params.rideType)) {
    throw new BadParamsError("coaster_ride_spec requires integer rideType");
  }
  if (params.rideObject !== undefined && (typeof params.rideObject !== "number" || !Number.isInteger(params.rideObject))) {
    throw new BadParamsError("coaster_ride_spec rideObject must be an integer");
  }
  const binding = getCoasterBinding();
  if (!binding) {
    return { spec: null };
  }
  return { spec: binding.getRideSpec(params.rideType, params.rideObject) };
}

export function coasterSimulate(params: Partial<CoasterSimRequest>): CoasterSimResult {
  if (
    typeof params.rideType !== "number" ||
    !Number.isInteger(params.rideType) ||
    typeof params.rideObject !== "number" ||
    !Number.isInteger(params.rideObject) ||
    !Array.isArray(params.pieces) ||
    params.pieces.length === 0
  ) {
    throw new BadParamsError("coaster_simulate requires rideType, rideObject, and non-empty pieces[]");
  }
  const binding = getCoasterBinding();
  if (!binding) {
    return {
      ok: false,
      error: "neuroCoaster native simulator is unavailable on unpatched OpenRCT2 builds",
      completedCircuit: false,
      reachedEnd: false,
      stalled: false,
      crashed: false,
      stationOverspeed: false,
      ticksSimulated: 0,
      rideTimeSeconds: 0,
      rideLengthMeters: 0,
      maxSpeedMph: 0,
      averageSpeedMph: 0,
      headSpeedMph: 0,
      maxPositiveVerticalG: 0,
      maxNegativeVerticalG: 0,
      maxLateralG: 0,
      drops: 0,
      highestDropMeters: 0,
      inversions: 0,
      totalAirTimeHundredths: 0,
      pieceStats: [],
    };
  }
  return binding.simulate(params as CoasterSimRequest);
}

export function coasterExportTd6(params: Partial<CoasterExportTd6Params>): CoasterExportTd6Result {
  if (typeof params.rideId !== "number" || !Number.isInteger(params.rideId)) {
    throw new BadParamsError("coaster_export_td6 requires integer rideId");
  }
  if (typeof params.filePath !== "string" || params.filePath.trim().length === 0) {
    throw new BadParamsError("coaster_export_td6 requires non-empty filePath");
  }
  const binding = getCoasterBinding();
  if (!binding) {
    return { ok: false, error: "neuroCoaster native exporter is unavailable on unpatched OpenRCT2 builds" };
  }
  return binding.exportTd6(params.rideId, params.filePath);
}
