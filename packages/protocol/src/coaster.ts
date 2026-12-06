/**
 * Reserved forward-compatible protocol types for Phase 2 (Custom Coaster Engine).
 * Aligned with OpenRCT2 `TrackElemType.h` and `RideRatings.h`.
 */

export type TrackElemTypeId = number;

export interface TrackHeadState {
  x: number;
  y: number;
  z: number;
  direction8: number;
  slope: number;
  bank: number;
  speedMph: number;
  energyMargin: number;
}

export interface RideRatingTuple {
  /** Fixed-point 2 decimal places (`fixed16_2dp`), e.g. 650 = 6.50. */
  excitement: number;
  intensity: number;
  nausea: number;
}

export type CoasterDiagnosticKind =
  | "stall"
  | "high_lateral_g"
  | "high_vertical_g"
  | "negative_vertical_g"
  | "station_overspeed"
  | "no_return_path";

export interface CoasterDiagnostic {
  sectionIndex: number;
  severity: "info" | "warning" | "fatal";
  kind: CoasterDiagnosticKind;
  message: string;
  suggestedFix?: string;
}

export interface CoasterSimRequest {
  rideId: number;
  trackElements: Array<{
    type: TrackElemTypeId;
    hasChain?: boolean;
    brakeSpeed?: number;
  }>;
}

export interface CoasterSimResult {
  completedCircuit: boolean;
  stalled: boolean;
  crashed: boolean;
  maxSpeedMph: number;
  maxPositiveVerticalG: number;
  maxNegativeVerticalG: number;
  maxLateralG: number;
  ratings?: RideRatingTuple;
  head?: TrackHeadState;
  diagnostics: CoasterDiagnostic[];
}
