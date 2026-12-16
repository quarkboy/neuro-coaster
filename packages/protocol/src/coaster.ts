/**
 * Protocol types for the custom coaster engine.
 * Aligned with OpenRCT2 `TrackElemType.h`, `RideRatings.h`, and `NeuroCoaster.cpp`.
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

export interface CoasterCapabilitiesResult {
  available: boolean;
  version?: number;
  reason?: "unpatched";
}

export interface CoasterRideSpecParams {
  rideType: number;
  rideObject?: number;
}

export interface CoasterRideSpecFlags {
  chainLift: boolean;
  steepLift: boolean;
  curvedLift?: boolean;
  startsInverted?: boolean;
  pairedFlyerTwists?: boolean;
  bankedCurves: boolean;
  brakes: boolean;
  blockBrakes: boolean;
  boosters: boolean;
  verticalLoop: boolean;
  corkscrew: boolean;
  steepSlopes: boolean;
  helix: boolean;
  poweredTrains?: boolean;
  upInclineRequiresLift?: boolean;
  noTestMode?: boolean;
}

export interface CoasterRideSpec {
  rideType: number;
  rideObject: number | null;
  hasTrack: boolean;
  isCoaster: boolean;
  supportedTrackTypes: number[];
  modes: number[];
  defaultMode: number;
  liftSpeedMin: number;
  liftSpeedMax: number;
  liftSpeedDefault: number;
  minCarsPerTrain: number;
  maxCarsPerTrain: number;
  maxHeight: number;
  clearanceHeight: number;
  /** Tenths per support level. Older builds omit construction prices. */
  supportPrice?: number;
  /** Track type to [base price in tenths, clearance Z for each sequence...]. */
  construction?: Record<number, number[]>;
  flags: CoasterRideSpecFlags;
}

export interface CoasterRideSpecResult {
  spec: CoasterRideSpec | null;
}

export interface CoasterSimPieceInput {
  type: TrackElemTypeId;
  /** World coordinates as expected by `TrackPlaceAction`. */
  x: number;
  y: number;
  z: number;
  /** Cardinal placement direction (0..3). */
  direction: number;
  hasChain?: boolean;
  inverted?: boolean;
  brakeSpeed?: number;
  seatRotation?: number;
}

export interface CoasterSimRequest {
  rideType: number;
  rideObject: number;
  pieces: CoasterSimPieceInput[];
  mode?: number;
  liftSpeed?: number;
  launchSpeed?: number;
  numTrains?: number;
  numCarsPerTrain?: number;
  maxTicks?: number;
  includeParkTerrain?: boolean;
  excludeRideId?: number;
  ignoreClearance?: boolean;
}

export interface CoasterPieceTelemetry {
  pieceIndex: number;
  visited: boolean;
  entrySpeedMph: number;
  exitSpeedMph: number;
  minSpeedMph: number;
  maxSpeedMph: number;
  maxVerticalG: number;
  minVerticalG: number;
  maxLateralG: number;
  /** Simulation tick (40 Hz) relative to station departure when the train first entered this piece. */
  entryTick?: number;
  /** Simulation tick (40 Hz) relative to station departure when the train last occupied this piece. */
  exitTick?: number;
}

export interface CoasterSimResult {
  ok: boolean;
  error?: string;
  placementError?: string;
  placementErrorIndex?: number;
  /** Native minimum rating checks on the measured track. Absent on older builds. */
  requirementsMet?: boolean;
  completedCircuit: boolean;
  reachedEnd: boolean;
  stalled: boolean;
  stallPieceIndex?: number;
  crashed: boolean;
  crashPieceIndex?: number;
  stationOverspeed: boolean;
  ticksSimulated: number;
  rideTimeSeconds: number;
  rideLengthMeters: number;
  maxSpeedMph: number;
  averageSpeedMph: number;
  headSpeedMph: number;
  maxPositiveVerticalG: number;
  maxNegativeVerticalG: number;
  maxLateralG: number;
  drops: number;
  highestDropMeters: number;
  inversions: number;
  totalAirTimeHundredths: number;
  ratings?: RideRatingTuple;
  head?: TrackHeadState;
  diagnostics?: CoasterDiagnostic[];
  pieceStats: CoasterPieceTelemetry[];
}

export interface CoasterExportTd6Params {
  rideId: number;
  filePath: string;
}

export interface CoasterExportTd6Result {
  ok: boolean;
  error?: string;
}
