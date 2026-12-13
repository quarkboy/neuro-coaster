import {
  CLEARANCE_Z,
  LAND_STEP_Z,
  RideMode,
  RideType,
  TrackElemType,
  tileKey,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { terrainBand, volumeFree, type TileGrid } from "../world/tile-grid.ts";
import { walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";

/** Maximum absolute world Z allowed by OpenRCT2 `TrackPlaceAction` (`254 * kCoordsZStep`). */
export const MAX_TRACK_WORLD_Z = 254 * 8;

export interface MacroPieceSpec {
  type: number;
  hasChain?: boolean;
  brakeSpeed?: number;
  seatRotation?: number;
}

export type MacroCategory =
  | "lift"
  | "drop"
  | "hill"
  | "turn"
  | "inversion"
  | "helix"
  | "straight"
  | "brakes";

export interface MacroElementDef {
  id: string;
  label: string;
  category: MacroCategory;
  pieces: MacroPieceSpec[];
  minEntrySpeedMph?: number;
}

export interface DraftSection {
  id: string;
  label: string;
  category: MacroCategory | "station" | "closure";
  pieces: MacroPieceSpec[];
  /** Inclusive start index in the flattened track piece array. */
  startIndex: number;
  /** Exclusive end index in the flattened track piece array. */
  endIndex: number;
}

export interface ZSpan {
  lowZ: number;
  highZ: number;
}

/** Per-tile stacked Z intervals occupied by track pieces, keyed by `tileKey(tx, ty)`. */
export type OccupiedTrackSpans = Map<string, ZSpan[]>;

export interface WalkedMacro {
  macro: MacroElementDef;
  pieces: CoasterSimPieceInput[];
  tiles: PieceTile[];
  next: TrackHead;
  dZ: number;
  minZ: number;
  maxZ: number;
}

export interface TrackClearanceOptions {
  surfaceOnly?: boolean;
  clearanceHeight?: number;
  /** Max allowed `highZ - cell.surfaceZ` in world Z units (`spec.maxHeight * LAND_STEP_Z`). */
  maxHeightAboveGroundZ?: number;
  /** Absolute maximum `highZ` in world Z units (defaults to `MAX_TRACK_WORLD_Z`). */
  maxAbsZ?: number;
  /** When true, skips terrain/scenery/path checks (useful for abstract flat-space sims). */
  ignoreTerrain?: boolean;
}

const E = TrackElemType;

function p(type: number, opts: Omit<MacroPieceSpec, "type"> = {}): MacroPieceSpec {
  return { type, ...opts };
}

function chain(type: number): MacroPieceSpec {
  return { type, hasChain: true };
}

function repeat<T>(count: number, make: () => T): T[] {
  return Array.from({ length: count }, make);
}

/**
 * Converts a target speed in mph into OpenRCT2's `TrackPlaceAction` `brakeSpeed`
 * integer (`0..30`, even steps of ~4.5 mph).
 */
export function mphToBrakeSpeed(mph: number): number {
  const step = Math.round(mph / 4.5) * 2;
  return Math.max(4, Math.min(30, step));
}

/** Maximum height above ground surface in world Z units allowed for `spec`. */
export function maxTrackHeightZ(spec: CoasterRideSpec): number {
  return Math.max(0, spec.maxHeight) * LAND_STEP_Z;
}

function verticalPlunge(): MacroPieceSpec[] {
  return [p(E.DOWN_60_TO_DOWN_90), p(E.DOWN_90), p(E.DOWN_90_TO_DOWN_60),
    p(E.DOWN_60_TO_DOWN_25), p(E.DOWN_25_TO_FLAT)];
}

/** A pair of half inversions must return to the starting rail orientation. */
function inversion(id: string, label: string, minEntrySpeedMph: number, ...types: number[]): MacroElementDef {
  return { id, label, category: "inversion", minEntrySpeedMph, pieces: types.map((type) => p(type)) };
}

/**
 * Full library of flat-to-flat macro elements. Filtered at runtime against each
 * ride's `CoasterRideSpec` and loaded `TrackSegmentInfo` map.
 */
export const MACRO_ELEMENT_CATALOG: readonly MacroElementDef[] = [
  // Lifts
  {
    id: "lift_short",
    label: "Short chain lift (+24ft)",
    category: "lift",
    pieces: [chain(E.FLAT_TO_UP_25), chain(E.UP_25), chain(E.UP_25), chain(E.UP_25_TO_FLAT)],
  },
  {
    id: "lift_medium",
    label: "Medium chain lift (+36ft)",
    category: "lift",
    pieces: [chain(E.FLAT_TO_UP_25), ...repeat(4, () => chain(E.UP_25)), chain(E.UP_25_TO_FLAT)],
  },
  {
    id: "lift_tall",
    label: "Tall chain lift (+54ft)",
    category: "lift",
    pieces: [chain(E.FLAT_TO_UP_25), ...repeat(7, () => chain(E.UP_25)), chain(E.UP_25_TO_FLAT)],
  },

  {
    id: "lift_vertical_approach",
    label: "High chain lift for a vertical plunge",
    category: "lift",
    pieces: [chain(E.FLAT_TO_UP_25), ...repeat(13, () => chain(E.UP_25)), chain(E.UP_25_TO_FLAT)],
  },
  {
    id: "lift_steep",
    label: "Steep 60° chain lift",
    category: "lift",
    pieces: [chain(E.FLAT_TO_UP_25), chain(E.UP_25_TO_UP_60), chain(E.UP_60),
      chain(E.UP_60_TO_UP_25), chain(E.UP_25_TO_FLAT)],
  },
  {
    id: "lift_curved_left",
    label: "Spiral chain lift left (180°)",
    category: "lift",
    pieces: repeat(2, () => chain(E.LEFT_CURVED_LIFT_HILL)),
  },
  {
    id: "lift_curved_right",
    label: "Spiral chain lift right (180°)",
    category: "lift",
    pieces: repeat(2, () => chain(E.RIGHT_CURVED_LIFT_HILL)),
  },

  // Drops
  {
    id: "drop_gentle_short",
    label: "Short gentle drop (-24ft)",
    category: "drop",
    pieces: [p(E.FLAT_TO_DOWN_25), p(E.DOWN_25), p(E.DOWN_25), p(E.DOWN_25_TO_FLAT)],
  },
  {
    id: "drop_gentle_medium",
    label: "Medium gentle drop (-36ft)",
    category: "drop",
    pieces: [p(E.FLAT_TO_DOWN_25), ...repeat(4, () => p(E.DOWN_25)), p(E.DOWN_25_TO_FLAT)],
  },
  {
    id: "drop_steep_medium",
    label: "Medium steep drop (-42ft)",
    category: "drop",
    pieces: [
      p(E.FLAT_TO_DOWN_25),
      p(E.DOWN_25_TO_DOWN_60),
      p(E.DOWN_60),
      p(E.DOWN_60_TO_DOWN_25),
      p(E.DOWN_25_TO_FLAT),
    ],
  },
  {
    id: "drop_steep_tall",
    label: "Tall steep drop (-54ft)",
    category: "drop",
    pieces: [
      p(E.FLAT_TO_DOWN_25),
      p(E.DOWN_25_TO_DOWN_60),
      p(E.DOWN_60),
      p(E.DOWN_60),
      p(E.DOWN_60_TO_DOWN_25),
      p(E.DOWN_25_TO_FLAT),
    ],
  },

  {
    id: "drop_vertical",
    label: "Vertical plunge (90°)",
    category: "drop",
    pieces: [p(E.FLAT_TO_DOWN_25), p(E.DOWN_25_TO_DOWN_60), ...verticalPlunge()],
  },
  {
    id: "drop_vertical_hold",
    label: "Holding brake and vertical plunge (90°)",
    category: "drop",
    pieces: [p(E.BRAKE_FOR_DROP), ...verticalPlunge()],
  },

  // Hills
  {
    id: "camelback_small",
    label: "Small airtime hill (up 18ft, down 18ft)",
    category: "hill",
    minEntrySpeedMph: 20,
    pieces: [
      p(E.FLAT_TO_UP_25),
      p(E.UP_25),
      p(E.UP_25_TO_FLAT),
      p(E.FLAT_TO_DOWN_25),
      p(E.DOWN_25),
      p(E.DOWN_25_TO_FLAT),
    ],
  },
  {
    id: "camelback_medium",
    label: "Medium airtime hill (up 24ft, down 24ft)",
    category: "hill",
    minEntrySpeedMph: 26,
    pieces: [
      p(E.FLAT_TO_UP_25),
      p(E.UP_25),
      p(E.UP_25),
      p(E.UP_25_TO_FLAT),
      p(E.FLAT_TO_DOWN_25),
      p(E.DOWN_25),
      p(E.DOWN_25),
      p(E.DOWN_25_TO_FLAT),
    ],
  },
  {
    id: "climb_unpowered",
    label: "Unpowered climb (+18ft)",
    category: "hill",
    minEntrySpeedMph: 20,
    pieces: [p(E.FLAT_TO_UP_25), p(E.UP_25), p(E.UP_25_TO_FLAT)],
  },

  // Banked turns (preferred for coasters)
  {
    id: "banked_turn_left_90_tight",
    label: "Banked tight left turn (90°)",
    category: "turn",
    pieces: [p(E.FLAT_TO_LEFT_BANK), p(E.LEFT_BANKED_QUARTER_TURN_3_TILES), p(E.LEFT_BANK_TO_FLAT)],
  },
  {
    id: "banked_turn_right_90_tight",
    label: "Banked tight right turn (90°)",
    category: "turn",
    pieces: [p(E.FLAT_TO_RIGHT_BANK), p(E.RIGHT_BANKED_QUARTER_TURN_3_TILES), p(E.RIGHT_BANK_TO_FLAT)],
  },
  {
    id: "banked_turn_left_90_wide",
    label: "Banked wide left turn (90°)",
    category: "turn",
    pieces: [p(E.FLAT_TO_LEFT_BANK), p(E.BANKED_LEFT_QUARTER_TURN_5_TILES), p(E.LEFT_BANK_TO_FLAT)],
  },
  {
    id: "banked_turn_right_90_wide",
    label: "Banked wide right turn (90°)",
    category: "turn",
    pieces: [p(E.FLAT_TO_RIGHT_BANK), p(E.BANKED_RIGHT_QUARTER_TURN_5_TILES), p(E.RIGHT_BANK_TO_FLAT)],
  },
  {
    id: "banked_u_turn_left",
    label: "Banked left U-turn (180°)",
    category: "turn",
    pieces: [
      p(E.FLAT_TO_LEFT_BANK),
      p(E.LEFT_BANKED_QUARTER_TURN_3_TILES),
      p(E.LEFT_BANKED_QUARTER_TURN_3_TILES),
      p(E.LEFT_BANK_TO_FLAT),
    ],
  },
  {
    id: "banked_u_turn_right",
    label: "Banked right U-turn (180°)",
    category: "turn",
    pieces: [
      p(E.FLAT_TO_RIGHT_BANK),
      p(E.RIGHT_BANKED_QUARTER_TURN_3_TILES),
      p(E.RIGHT_BANKED_QUARTER_TURN_3_TILES),
      p(E.RIGHT_BANK_TO_FLAT),
    ],
  },

  // Unbanked turns & S-bends
  {
    id: "turn_left_90_tight",
    label: "Unbanked tight left turn (90°)",
    category: "turn",
    pieces: [p(E.LEFT_QUARTER_TURN_3_TILES)],
  },
  {
    id: "turn_right_90_tight",
    label: "Unbanked tight right turn (90°)",
    category: "turn",
    pieces: [p(E.RIGHT_QUARTER_TURN_3_TILES)],
  },
  {
    id: "turn_left_90_wide",
    label: "Unbanked wide left turn (90°)",
    category: "turn",
    pieces: [p(E.LEFT_QUARTER_TURN_5_TILES)],
  },
  {
    id: "turn_right_90_wide",
    label: "Unbanked wide right turn (90°)",
    category: "turn",
    pieces: [p(E.RIGHT_QUARTER_TURN_5_TILES)],
  },
  {
    id: "s_bend_left",
    label: "S-bend left (1 tile offset)",
    category: "turn",
    pieces: [p(E.S_BEND_LEFT)],
  },
  {
    id: "s_bend_right",
    label: "S-bend right (1 tile offset)",
    category: "turn",
    pieces: [p(E.S_BEND_RIGHT)],
  },

  // Helices
  {
    id: "helix_down_left",
    label: "Banked helix down left (180°)",
    category: "helix",
    pieces: [p(E.FLAT_TO_LEFT_BANK), p(E.LEFT_HALF_BANKED_HELIX_DOWN_SMALL), p(E.LEFT_BANK_TO_FLAT)],
  },
  {
    id: "helix_down_right",
    label: "Banked helix down right (180°)",
    category: "helix",
    pieces: [p(E.FLAT_TO_RIGHT_BANK), p(E.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL), p(E.RIGHT_BANK_TO_FLAT)],
  },
  {
    id: "helix_up_left",
    label: "Banked helix up left (180°)",
    category: "helix",
    minEntrySpeedMph: 26,
    pieces: [p(E.FLAT_TO_LEFT_BANK), p(E.LEFT_HALF_BANKED_HELIX_UP_SMALL), p(E.LEFT_BANK_TO_FLAT)],
  },
  {
    id: "helix_up_right",
    label: "Banked helix up right (180°)",
    category: "helix",
    minEntrySpeedMph: 26,
    pieces: [p(E.FLAT_TO_RIGHT_BANK), p(E.RIGHT_HALF_BANKED_HELIX_UP_SMALL), p(E.RIGHT_BANK_TO_FLAT)],
  },
  {
    id: "helix_quarter_down_left",
    label: "Banked helix down left (180°)",
    category: "helix",
    pieces: [
      p(E.FLAT_TO_LEFT_BANK),
      p(E.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN),
      p(E.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN),
      p(E.LEFT_BANK_TO_FLAT),
    ],
  },
  {
    id: "helix_quarter_down_right",
    label: "Banked helix down right (180°)",
    category: "helix",
    pieces: [
      p(E.FLAT_TO_RIGHT_BANK),
      p(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN),
      p(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN),
      p(E.RIGHT_BANK_TO_FLAT),
    ],
  },
  {
    id: "helix_quarter_up_left",
    label: "Banked helix up left (180°)",
    category: "helix",
    minEntrySpeedMph: 26,
    pieces: [
      p(E.FLAT_TO_LEFT_BANK),
      p(E.LEFT_QUARTER_BANKED_HELIX_LARGE_UP),
      p(E.LEFT_QUARTER_BANKED_HELIX_LARGE_UP),
      p(E.LEFT_BANK_TO_FLAT),
    ],
  },
  {
    id: "helix_quarter_up_right",
    label: "Banked helix up right (180°)",
    category: "helix",
    minEntrySpeedMph: 26,
    pieces: [
      p(E.FLAT_TO_RIGHT_BANK),
      p(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP),
      p(E.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP),
      p(E.RIGHT_BANK_TO_FLAT),
    ],
  },

  // Inversions
  inversion("barrel_roll", "Barrel roll", 24, E.LEFT_BARREL_ROLL_UP_TO_DOWN, E.RIGHT_BARREL_ROLL_DOWN_TO_UP),
  inversion("zero_g_roll", "Zero-G roll", 30, E.FLAT_TO_UP_25, E.LEFT_ZERO_G_ROLL_UP,
    E.RIGHT_ZERO_G_ROLL_DOWN, E.DOWN_25_TO_FLAT),
  inversion("inline_twist", "Inline twist", 24, E.LEFT_TWIST_DOWN_TO_UP, E.RIGHT_TWIST_UP_TO_DOWN),
  inversion("immelmann", "Immelmann reversal", 40, E.FLAT_TO_UP_25, E.HALF_LOOP_UP, E.LEFT_TWIST_UP_TO_DOWN),
  inversion("dive_loop", "Twist into diving half loop", 24, E.RIGHT_TWIST_DOWN_TO_UP, E.HALF_LOOP_DOWN, E.DOWN_25_TO_FLAT),
  {
    id: "vertical_loop_left",
    label: "Vertical loop (left)",
    category: "inversion",
    minEntrySpeedMph: 32,
    pieces: [p(E.FLAT_TO_UP_25), p(E.LEFT_VERTICAL_LOOP), p(E.DOWN_25_TO_FLAT)],
  },
  {
    id: "vertical_loop_right",
    label: "Vertical loop (right)",
    category: "inversion",
    minEntrySpeedMph: 32,
    pieces: [p(E.FLAT_TO_UP_25), p(E.RIGHT_VERTICAL_LOOP), p(E.DOWN_25_TO_FLAT)],
  },
  {
    id: "corkscrew_left",
    label: "Corkscrew (left)",
    category: "inversion",
    minEntrySpeedMph: 30,
    pieces: [p(E.LEFT_CORKSCREW_UP), p(E.RIGHT_CORKSCREW_DOWN)],
  },
  {
    id: "corkscrew_right",
    label: "Corkscrew (right)",
    category: "inversion",
    minEntrySpeedMph: 30,
    pieces: [p(E.RIGHT_CORKSCREW_UP), p(E.LEFT_CORKSCREW_DOWN)],
  },

  // Straights, brakes & boosters
  {
    id: "straight_2",
    label: "Straight (2 tiles)",
    category: "straight",
    pieces: [p(E.FLAT), p(E.FLAT)],
  },
  {
    id: "straight_4",
    label: "Straight (4 tiles)",
    category: "straight",
    pieces: [p(E.FLAT), p(E.FLAT), p(E.FLAT), p(E.FLAT)],
  },
  {
    id: "brake_run_3",
    label: "Trim brake run (3 tiles -> ~9 mph)",
    category: "brakes",
    pieces: [
      p(E.BRAKES, { brakeSpeed: 8 }),
      p(E.BRAKES, { brakeSpeed: 6 }),
      p(E.BRAKES, { brakeSpeed: 4 }),
    ],
  },
  {
    id: "booster_3",
    label: "Booster run (3 tiles -> ~31 mph)",
    category: "brakes",
    pieces: [
      p(E.BOOSTER, { brakeSpeed: 14 }),
      p(E.BOOSTER, { brakeSpeed: 14 }),
      p(E.BOOSTER, { brakeSpeed: 14 }),
    ],
  },
];

const UPWARD_SLOPE_TYPES: ReadonlySet<number> = new Set([
  E.FLAT_TO_UP_25,
  E.UP_25,
  E.UP_25_TO_FLAT,
  E.UP_60,
  E.UP_25_TO_UP_60,
  E.UP_60_TO_UP_25,
]);

/** True when a coaster supports continuous-circuit station launches (LIM Launched, etc.). */
export function supportsStationLaunch(spec: CoasterRideSpec): boolean {
  return spec.modes.some(
    (m) =>
      m === RideMode.POWERED_LAUNCH ||
      m === RideMode.POWERED_LAUNCH_PASSTHROUGH ||
      m === RideMode.POWERED_LAUNCH_BLOCK_SECTIONED,
  );
}

/** Terminal layouts, kept out of the flat-to-flat circuit vocabulary.
 * Powered launch (not passthrough) catches a returning train at the station. */
export const IMPULSE_SPIKES: readonly MacroElementDef[] = [8, 10].map((height) => ({
  id: `impulse_spike_${height}`,
  label: `Launch shuttle with a ${height}-piece vertical spike`,
  category: "lift",
  pieces: [p(E.FLAT), p(E.FLAT_TO_UP_25), p(E.UP_25_TO_UP_60), p(E.UP_60_TO_UP_90),
    ...repeat(height, () => p(E.UP_90))],
}));

export function isImpulseShuttle(spec: CoasterRideSpec): boolean {
  return spec.rideType === RideType.INVERTED_IMPULSE_COASTER &&
    spec.modes.includes(RideMode.POWERED_LAUNCH) &&
    [E.BEGIN_STATION, E.MIDDLE_STATION, E.END_STATION].every((type) => spec.supportedTrackTypes.includes(type)) &&
    IMPULSE_SPIKES[0]!.pieces.every((piece) => spec.supportedTrackTypes.includes(piece.type));
}

/** A station and either a supported shuttle layout or a routable powered circuit. */
export function isCustomCoasterEligible(spec: CoasterRideSpec): boolean {
  if (!spec.hasTrack || !spec.isCoaster) return false;
  const supported = new Set(spec.supportedTrackTypes);
  if (!supported.has(E.BEGIN_STATION)) return false;
  if (spec.rideType === RideType.INVERTED_IMPULSE_COASTER) return isImpulseShuttle(spec);
  const hasQuarterTurn =
    supported.has(E.LEFT_QUARTER_TURN_1_TILE) ||
    supported.has(E.LEFT_QUARTER_TURN_3_TILES) ||
    supported.has(E.LEFT_QUARTER_TURN_5_TILES);
  if (!hasQuarterTurn) return false;
  if (!supported.has(E.UP_25) || !supported.has(E.DOWN_25)) return false;
  return (
    spec.flags.chainLift ||
    Boolean(spec.flags.curvedLift && supported.has(E.LEFT_CURVED_LIFT_HILL) && supported.has(E.RIGHT_CURVED_LIFT_HILL)) ||
    spec.flags.boosters ||
    Boolean(spec.flags.poweredTrains) ||
    supportsStationLaunch(spec)
  );
}

/** Returns the macro elements supported by `spec` and present in `segmentsByType`. */
export function getSupportedMacroElements(
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
): MacroElementDef[] {
  const supported = new Set(spec.supportedTrackTypes);
  if (isImpulseShuttle(spec)) return [];
  const hasHalfHelixDown =
    supported.has(E.LEFT_HALF_BANKED_HELIX_DOWN_SMALL) || supported.has(E.LEFT_HALF_BANKED_HELIX_DOWN_LARGE);
  const hasHalfHelixUp =
    supported.has(E.LEFT_HALF_BANKED_HELIX_UP_SMALL) || supported.has(E.LEFT_HALF_BANKED_HELIX_UP_LARGE);

  const macros = MACRO_ELEMENT_CATALOG.filter((macro) => {
    if (macro.category === "lift") {
      if (macro.id.startsWith("lift_curved_") ? !spec.flags.curvedLift : !spec.flags.chainLift) return false;
      if (macro.id === "lift_vertical_approach" && !supported.has(E.DOWN_90)) return false;
      if (macro.id === "lift_steep" && !spec.flags.steepLift) return false;
    }
    if (macro.category === "helix" && (!spec.flags.helix || !spec.flags.bankedCurves)) return false;
    if (macro.id.startsWith("helix_quarter_down_") && hasHalfHelixDown) return false;
    if (macro.id.startsWith("helix_quarter_up_") && hasHalfHelixUp) return false;
    if (macro.id.startsWith("drop_steep") && !spec.flags.steepSlopes) return false;
    if (macro.id.startsWith("banked_") && !spec.flags.bankedCurves) return false;
    if (macro.id.startsWith("vertical_loop") && !spec.flags.verticalLoop) return false;
    if (macro.id.startsWith("corkscrew") && !spec.flags.corkscrew) return false;
    if (macro.id.startsWith("brake_run") && !spec.flags.brakes) return false;
    if (macro.id.startsWith("booster") && !spec.flags.boosters) return false;
    if (spec.flags.upInclineRequiresLift && macro.pieces.some((pc) => UPWARD_SLOPE_TYPES.has(pc.type) && !pc.hasChain)) {
      return false;
    }

    return macro.pieces.every((piece) => supported.has(piece.type) && segmentsByType.has(piece.type));
  });

  // The second twist belongs to the opposite paint variant. Never enable its
  // other pieces in the base palette or leave the router on the opposite rail.
  if (spec.flags.pairedFlyerTwists) {
    const [first, second] = spec.flags.startsInverted
      ? [E.LEFT_FLYER_TWIST_DOWN, E.RIGHT_FLYER_TWIST_UP]
      : [E.LEFT_FLYER_TWIST_UP, E.RIGHT_FLYER_TWIST_DOWN];
    if (supported.has(first) && segmentsByType.has(first) && segmentsByType.has(second)) {
      macros.unshift(inversion("flyer_twist", "Flying inline roll", 24, first, second));
    }
  }
  return macros;
}

/** Resolve the rail variant for native actions and the isolated simulator alike. */
export function withTrackVariant(spec: CoasterRideSpec, piece: CoasterSimPieceInput): CoasterSimPieceInput {
  switch (piece.type) {
    case E.LEFT_FLYER_TWIST_UP:
    case E.RIGHT_FLYER_TWIST_UP:
      return { ...piece, inverted: false };
    case E.LEFT_FLYER_TWIST_DOWN:
    case E.RIGHT_FLYER_TWIST_DOWN:
      return { ...piece, inverted: true };
    default:
      return spec.flags.startsInverted ? { ...piece, inverted: true } : piece;
  }
}

/** Walks one macro element from `head`, returning sim-ready pieces and occupied tiles. */
export function walkMacroElement(
  head: TrackHead,
  macro: MacroElementDef,
  segmentsByType: Map<number, TrackSegmentInfo>,
): WalkedMacro | null {
  const walked = walkTrack(
    macro.pieces.map((m) => m.type),
    segmentsByType,
    head,
  );
  if (!walked || (walked.end.direction & 4) !== 0) {
    return null;
  }

  const pieces: CoasterSimPieceInput[] = [];
  const tiles: PieceTile[] = [];
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < walked.pieces.length; i++) {
    const wp = walked.pieces[i]!;
    const spec = macro.pieces[i]!;
    pieces.push({
      type: spec.type,
      x: wp.x,
      y: wp.y,
      z: wp.z,
      direction: wp.direction,
      ...(spec.hasChain ? { hasChain: true } : {}),
      ...(spec.brakeSpeed !== undefined ? { brakeSpeed: spec.brakeSpeed } : {}),
      ...(spec.seatRotation !== undefined ? { seatRotation: spec.seatRotation } : {}),
    });
    for (const t of wp.tiles) {
      tiles.push(t);
      if (t.lowZ < minZ) minZ = t.lowZ;
      if (t.highZ > maxZ) maxZ = t.highZ;
    }
  }

  return {
    macro,
    pieces,
    tiles,
    next: walked.end,
    dZ: walked.end.z - head.z,
    minZ: Number.isFinite(minZ) ? minZ : head.z,
    maxZ: Number.isFinite(maxZ) ? maxZ : head.z,
  };
}

/** Walks a sequence of `MacroPieceSpec`s from `start` into `CoasterSimPieceInput[]`. */
export function walkMacroSpecs(
  start: TrackHead,
  specs: readonly MacroPieceSpec[],
  segmentsByType: Map<number, TrackSegmentInfo>,
): { pieces: CoasterSimPieceInput[]; tiles: PieceTile[]; end: TrackHead } | null {
  const walked = walkTrack(
    specs.map((s) => s.type),
    segmentsByType,
    start,
  );
  if (!walked) return null;

  const pieces: CoasterSimPieceInput[] = walked.pieces.map((wp, i) => {
    const s = specs[i]!;
    return {
      type: s.type,
      x: wp.x,
      y: wp.y,
      z: wp.z,
      direction: wp.direction,
      ...(s.hasChain ? { hasChain: true } : {}),
      ...(s.brakeSpeed !== undefined ? { brakeSpeed: s.brakeSpeed } : {}),
      ...(s.seatRotation !== undefined ? { seatRotation: s.seatRotation } : {}),
    };
  });
  return {
    pieces,
    tiles: walked.pieces.flatMap((wp) => wp.tiles),
    end: walked.end,
  };
}

export function buildOccupiedSpans(tiles: Iterable<PieceTile>): OccupiedTrackSpans {
  const map: OccupiedTrackSpans = new Map();
  addOccupiedSpans(map, tiles);
  return map;
}

export function addOccupiedSpans(map: OccupiedTrackSpans, tiles: Iterable<PieceTile>): void {
  for (const t of tiles) {
    const key = tileKey(t.x, t.y);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push({ lowZ: t.lowZ, highZ: t.highZ });
  }
}

export function spansOverlap(a: ZSpan, b: ZSpan): boolean {
  return a.lowZ < b.highZ && a.highZ > b.lowZ;
}

/**
 * Checks whether placing `tiles` on `grid` is owned, in-bounds, wholly clear of land,
 * below height limits, and free of collisions with `grid` spans and `occupiedSpans`.
 */
export function isTrackFootprintClear(
  grid: TileGrid,
  tiles: readonly PieceTile[],
  occupiedSpans: OccupiedTrackSpans,
  opts: TrackClearanceOptions = {},
): boolean {
  const maxAbsZ = opts.maxAbsZ ?? MAX_TRACK_WORLD_Z;
  let previousUnderground = false;

  for (const t of tiles) {
    if (t.lowZ < 16 || t.highZ > maxAbsZ) return false;
    const cell = grid.get(t.x, t.y);
    if (!cell || cell.isParkEntrance) return false;
    const highZ = t.highZ + Math.max(0, (opts.clearanceHeight ?? CLEARANCE_Z) - CLEARANCE_Z);
    if (!grid.permits(cell, t.lowZ, highZ)) return false;

    let clearance = t;
    if (!opts.ignoreTerrain) {
      const band = terrainBand(cell, t.lowZ, highZ);
      if (band === "blocked" || t.onlyUnderwater) return false;
      const underground = band === "underground";
      if (underground && (opts.surfaceOnly || t.onlyAboveGround)) return false;
      // A portal can lie between elements of a macro, never arbitrarily
      // across a multi-tile turn. Conservatively exclude mixed sequences.
      if (t.continuation && underground !== previousUnderground) return false;
      previousUnderground = underground;
      if (opts.maxHeightAboveGroundZ !== undefined && t.highZ - cell.surfaceZ > opts.maxHeightAboveGroundZ) {
        return false;
      }
      if (underground && highZ > t.highZ) clearance = { ...t, highZ };
      if (!volumeFree(cell, t.lowZ, clearance.highZ)) return false;
    }

    const existing = occupiedSpans.get(tileKey(t.x, t.y));
    if (existing) {
      for (const span of existing) {
        if (spansOverlap(clearance, span)) return false;
      }
    }
  }
  return true;
}
