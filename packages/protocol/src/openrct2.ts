/**
 * Named OpenRCT2 `v0.5.7` engine constants used in `GameAction` arguments and
 * state readouts. Values are verified against the pinned sources
 * (`ride/Ride.h`, `ride/ted/TrackElemType.h`, `actions/**`); keep them in step
 * with `openrct2/PIN.txt` when rebasing.
 */

/** `ride_type` ids the planners name. Coaster types otherwise come from the live ride spec. */
export const RideType = {
  MINIATURE_RAILWAY: 5,
  MONORAIL: 6,
  BOAT_HIRE: 8,
  CAR_RIDE: 11,
  LAUNCHED_FREEFALL: 12,
  OBSERVATION_TOWER: 14,
  DINGHY_SLIDE: 16,
  CHAIRLIFT: 18,
  MAZE: 20,
  SPIRAL_SLIDE: 21,
  GO_KARTS: 22,
  LOG_FLUME: 23,
  RIVER_RAPIDS: 24,
  DODGEMS: 25,
  SWINGING_SHIP: 26,
  SWINGING_INVERTER_SHIP: 27,
  FOOD_STALL: 28,
  DRINK_STALL: 30,
  SHOP: 32,
  MERRY_GO_ROUND: 33,
  INFORMATION_KIOSK: 35,
  TOILETS: 36,
  FERRIS_WHEEL: 37,
  MOTION_SIMULATOR: 38,
  CINEMA_3D: 39,
  TOP_SPIN: 40,
  SPACE_RINGS: 41,
  REVERSE_FREEFALL_COASTER: 42,
  LIFT: 43,
  CASH_MACHINE: 45,
  TWIST: 46,
  HAUNTED_HOUSE: 47,
  FIRST_AID: 48,
  CIRCUS: 49,
  GHOST_TRAIN: 50,
  SPLASH_BOATS: 60,
  MINI_HELICOPTERS: 61,
  SUSPENDED_MONORAIL: 63,
  HEARTLINE_TWISTER_COASTER: 66,
  MINI_GOLF: 67,
  ROTO_DROP: 69,
  FLYING_SAUCERS: 70,
  CROOKED_HOUSE: 71,
  MONORAIL_CYCLES: 72,
  AIR_POWERED_VERTICAL_COASTER: 75,
  MAGIC_CARPET: 77,
  SUBMARINE_RIDE: 78,
  RIVER_RAFTS: 79,
  ENTERPRISE: 81,
  INVERTED_IMPULSE_COASTER: 86,
  MONSTER_TRUCKS: 93,
} as const;

/** `TrackElemType` values from OpenRCT2 `TrackElemType.h`. */
export const TrackElemType = {
  // Station and flat
  FLAT: 0,
  END_STATION: 1,
  BEGIN_STATION: 2,
  MIDDLE_STATION: 3,

  // Slopes
  UP_25: 4,
  UP_60: 5,
  FLAT_TO_UP_25: 6,
  UP_25_TO_UP_60: 7,
  UP_60_TO_UP_25: 8,
  UP_25_TO_FLAT: 9,
  DOWN_25: 10,
  DOWN_60: 11,
  FLAT_TO_DOWN_25: 12,
  DOWN_25_TO_DOWN_60: 13,
  DOWN_60_TO_DOWN_25: 14,
  DOWN_25_TO_FLAT: 15,
  UP_90: 126,
  DOWN_90: 127,
  UP_60_TO_UP_90: 128,
  DOWN_90_TO_DOWN_60: 129,
  UP_90_TO_UP_60: 130,
  DOWN_60_TO_DOWN_90: 131,
  BRAKE_FOR_DROP: 132,
  LEFT_CURVED_LIFT_HILL: 209,
  RIGHT_CURVED_LIFT_HILL: 210,

  // Diagonals
  LEFT_EIGHTH_TO_DIAG: 133,
  RIGHT_EIGHTH_TO_DIAG: 134,
  LEFT_EIGHTH_TO_ORTHOGONAL: 135,
  RIGHT_EIGHTH_TO_ORTHOGONAL: 136,
  DIAG_FLAT: 141,

  // Turns and banking
  LEFT_QUARTER_TURN_5_TILES: 16,
  RIGHT_QUARTER_TURN_5_TILES: 17,
  FLAT_TO_LEFT_BANK: 18,
  FLAT_TO_RIGHT_BANK: 19,
  LEFT_BANK_TO_FLAT: 20,
  RIGHT_BANK_TO_FLAT: 21,
  BANKED_LEFT_QUARTER_TURN_5_TILES: 22,
  BANKED_RIGHT_QUARTER_TURN_5_TILES: 23,
  LEFT_BANK: 32,
  RIGHT_BANK: 33,
  S_BEND_LEFT: 38,
  S_BEND_RIGHT: 39,
  LEFT_QUARTER_TURN_3_TILES: 42,
  RIGHT_QUARTER_TURN_3_TILES: 43,
  LEFT_BANKED_QUARTER_TURN_3_TILES: 44,
  RIGHT_BANKED_QUARTER_TURN_3_TILES: 45,
  LEFT_QUARTER_TURN_1_TILE: 50,
  RIGHT_QUARTER_TURN_1_TILE: 51,

  // Inversions
  LEFT_VERTICAL_LOOP: 40,
  RIGHT_VERTICAL_LOOP: 41,
  LEFT_TWIST_DOWN_TO_UP: 52,
  RIGHT_TWIST_DOWN_TO_UP: 53,
  LEFT_TWIST_UP_TO_DOWN: 54,
  RIGHT_TWIST_UP_TO_DOWN: 55,
  HALF_LOOP_UP: 56,
  HALF_LOOP_DOWN: 57,
  LEFT_CORKSCREW_UP: 58,
  RIGHT_CORKSCREW_UP: 59,
  LEFT_CORKSCREW_DOWN: 60,
  RIGHT_CORKSCREW_DOWN: 61,
  LEFT_BARREL_ROLL_UP_TO_DOWN: 174,
  RIGHT_BARREL_ROLL_UP_TO_DOWN: 175,
  LEFT_BARREL_ROLL_DOWN_TO_UP: 176,
  RIGHT_BARREL_ROLL_DOWN_TO_UP: 177,
  LEFT_FLYER_TWIST_UP: 187,
  RIGHT_FLYER_TWIST_UP: 188,
  LEFT_FLYER_TWIST_DOWN: 189,
  RIGHT_FLYER_TWIST_DOWN: 190,
  LEFT_ZERO_G_ROLL_UP: 275,
  RIGHT_ZERO_G_ROLL_UP: 276,
  LEFT_ZERO_G_ROLL_DOWN: 277,
  RIGHT_ZERO_G_ROLL_DOWN: 278,

  // Helices
  LEFT_HALF_BANKED_HELIX_UP_SMALL: 87,
  RIGHT_HALF_BANKED_HELIX_UP_SMALL: 88,
  LEFT_HALF_BANKED_HELIX_DOWN_SMALL: 89,
  RIGHT_HALF_BANKED_HELIX_DOWN_SMALL: 90,
  LEFT_HALF_BANKED_HELIX_UP_LARGE: 91,
  RIGHT_HALF_BANKED_HELIX_UP_LARGE: 92,
  LEFT_HALF_BANKED_HELIX_DOWN_LARGE: 93,
  RIGHT_HALF_BANKED_HELIX_DOWN_LARGE: 94,
  LEFT_QUARTER_BANKED_HELIX_LARGE_UP: 102,
  RIGHT_QUARTER_BANKED_HELIX_LARGE_UP: 103,
  LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN: 104,
  RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN: 105,

  // Speed control and photo
  BRAKES: 99,
  BOOSTER: 100,
  ON_RIDE_PHOTO: 114,
  BLOCK_BRAKES: 216,

  // Pieces of particular rides
  REVERSE_FREEFALL_SLOPE: 124,
  REVERSE_FREEFALL_VERTICAL: 125,
  HEARTLINE_TRANSFER_UP: 197,
  HEARTLINE_TRANSFER_DOWN: 198,
  LEFT_HEARTLINE_ROLL: 199,
  RIGHT_HEARTLINE_ROLL: 200,
  MINI_GOLF_HOLE_A: 201,
  MINI_GOLF_HOLE_B: 202,
  MINI_GOLF_HOLE_C: 203,
  MINI_GOLF_HOLE_D: 204,
  MINI_GOLF_HOLE_E: 205,
  TOWER_BASE: 66,
  TOWER_SECTION: 67,
  MAZE: 101,
  WATERFALL: 112,
  RAPIDS: 113,
  WHIRLPOOL: 120,
  LOG_FLUME_REVERSER: 172,
  SPINNING_TUNNEL: 173,
  INVERTED_UP_90_TO_FLAT_QUARTER_LOOP: 255,
  ROTATION_CONTROL_TOGGLE: 256,

  // Flat ride bases
  FLAT_TRACK_1X4_A: 257,
  FLAT_TRACK_2X2: 258,
  FLAT_TRACK_4X4: 259,
  FLAT_TRACK_1X5: 261,
  FLAT_TRACK_1X1_A: 262,
  FLAT_TRACK_1X4_B: 263,
  FLAT_TRACK_1X1_B: 264,
  FLAT_TRACK_1X4_C: 265,
  FLAT_TRACK_3X3: 266,
} as const;

export const RideFlag = {
  BROKEN_DOWN: 1 << 7,
  CRASHED: 1 << 10,
  HAS_STALLED_VEHICLE: 1 << 11,
  INDESTRUCTIBLE_TRACK: 1 << 15,
} as const;

/** `flags` bits common to every `GameAction` (`OpenRCT2::GameActions::CommandFlag`). */
export const CommandFlag = {
  NO_SPEND: 1 << 5,
  GHOST: 1 << 6,
  TRACK_DESIGN: 1 << 7,
} as const;

/** `ridesetstatus.status`. */
export const RideStatus = {
  CLOSED: 0,
  OPEN: 1,
  TESTING: 2,
} as const;

/** `ridesetsetting.setting` (`OpenRCT2::RideSetSetting`). */
export const RideSetSetting = {
  MODE: 0,
  DEPARTURE: 1,
  MIN_WAITING_TIME: 2,
  MAX_WAITING_TIME: 3,
  OPERATION: 4,
  INSPECTION_INTERVAL: 5,
  MUSIC: 6,
  MUSIC_TYPE: 7,
  LIFT_HILL_SPEED: 8,
  NUM_CIRCUITS: 9,
  RIDE_TYPE: 10,
} as const;

/** `ridesetsetting.value` when setting `MODE` (`OpenRCT2::RideMode`). */
export const RideMode = {
  CONTINUOUS_CIRCUIT: 1,
  REVERSE_INCLINE_LAUNCHED_SHUTTLE: 2,
  POWERED_LAUNCH_PASSTHROUGH: 3,
  STATION_TO_STATION: 8,
  LIM_POWERED_LAUNCH: 23,
  CONTINUOUS_CIRCUIT_BLOCK_SECTIONED: 34,
  POWERED_LAUNCH: 35,
  POWERED_LAUNCH_BLOCK_SECTIONED: 36,
} as const;

/** Modes whose operation setting is the speed of a launch from the station. */
export function isStationLaunchMode(mode: number): boolean {
  return mode === RideMode.POWERED_LAUNCH || mode === RideMode.POWERED_LAUNCH_PASSTHROUGH ||
    mode === RideMode.POWERED_LAUNCH_BLOCK_SECTIONED || mode === RideMode.LIM_POWERED_LAUNCH;
}

/** `ridedemolish.modifyType`. */
export const RideModifyType = {
  DEMOLISH: 0,
  RENEW: 1,
} as const;

/** `ridesetvehicle.type`. */
export const RideSetVehicleType = {
  NUM_TRAINS: 0,
  NUM_CARS_PER_TRAIN: 1,
} as const;

/** `trackplace.trackPlaceFlags` bits. */
export const TrackPlaceFlag = {
  CHAIN_LIFT: 1,
  INVERTED: 2,
} as const;

/** `footpathplace.constructFlags` bits. */
export const FootpathConstructFlag = {
  QUEUE: 1,
  LEGACY_PATH_OBJECT: 2,
} as const;

/** `footpathplace.direction` value asking the engine to auto-connect edges. */
export const FOOTPATH_DIRECTION_AUTO = 255;

/** `staffhire.staffType`. */
export const StaffType = {
  HANDYMAN: 0,
  MECHANIC: 1,
  SECURITY: 2,
  ENTERTAINER: 3,
} as const;

/** `staffOrders` bitmasks. */
export const StaffOrders = {
  /** The single handyman order bit for sweeping paths. */
  HANDYMAN_SWEEPING: 1,
  /** The single mechanic order bit for answering breakdowns. */
  MECHANIC_FIX_RIDES: 2,
  /** Sweep + water gardens + empty bins, no mowing (keeps handymen on paths). */
  HANDYMAN_NO_MOWING: 7,
  /** Inspect + fix rides. */
  MECHANIC_ALL: 3,
  NONE: 0,
} as const;

/** Entertainer costume indices tried in order when hiring. */
export const ENTERTAINER_COSTUMES: readonly number[] = [3, 4, 5, 6, 7, 8];

/** `staffsetpatrolarea.mode`. */
export const PatrolAreaMode = {
  SET: 0,
  UNSET: 1,
  CLEAR_ALL: 2,
} as const;

/** `parksetparameter.parameter`. */
export const ParkParameter = {
  CLOSE: 0,
  OPEN: 1,
} as const;

/** `peeppickup.type`. */
export const PeepPickupType = {
  PICKUP: 0,
  CANCEL: 1,
  PLACE: 2,
} as const;

/** OpenRCT2 `ScenerySelection.SceneryType` values (`SCENERY_TYPE_*`). */
export const SceneryType = {
  SMALL: 0,
  PATH_ITEM: 1,
  WALL: 2,
  LARGE: 3,
  BANNER: 4,
} as const;

/** `parksetresearchfunding.priorities` category bits. */
export const ResearchCategoryBit = {
  transport: 1 << 0,
  gentle: 1 << 1,
  coasters: 1 << 2,
  thrill: 1 << 3,
  water: 1 << 4,
  shops: 1 << 5,
  scenery: 1 << 6,
} as const;
export type ResearchFocus = keyof typeof ResearchCategoryBit;

/** `parksetresearchfunding.fundingAmount` (0 none .. 3 maximum). */
export const RESEARCH_FUNDING_NORMAL = 2;

/** `parkmarketing.type`. */
export const AdCampaignType = {
  free_entry: 0,
  ride_voucher: 1,
  half_price: 2,
  food_voucher: 3,
  park_ads: 4,
  ride_ads: 5,
} as const;
export type AdCampaign = keyof typeof AdCampaignType;

/** Guest thought `item` value meaning "no associated ride/item". */
export const THOUGHT_ITEM_NONE = 65535;

/** `EntranceElement.object` value identifying a park entrance (vs ride entrance/exit). */
export const ENTRANCE_OBJECT_PARK = 2;

/** `gamesetspeed.speed` accepted range. */
export type GameSpeed = 1 | 2 | 3 | 4;
export function isGameSpeed(v: unknown): v is GameSpeed {
  return v === 1 || v === 2 || v === 3 || v === 4;
}

/** Side length of a guest heat-map cell, in tiles. */
export const HEAT_CELL_TILES = 8;

/** Null `ObjectEntryIndex` (`uint16_t` max). */
export const OBJECT_ENTRY_INDEX_NULL = 65535;

/** `landraise` / `landlower` `selectionType` (`OpenRCT2::MapSelectType`). */
export const MapSelectType = {
  CORNER_0: 0,
  CORNER_1: 1,
  CORNER_2: 2,
  CORNER_3: 3,
  FULL: 4,
} as const;

/** `clearscenery.itemsToClear` bitmask (`OpenRCT2::GameActions::ClearableItem`). */
export const ClearableItemFlag = {
  SMALL_SCENERY: 1 << 0,
  LARGE_SCENERY: 1 << 1,
  FOOTPATHS: 1 << 2,
  WALLS: 1 << 3,
  PATH_ADDITIONS: 1 << 4,
} as const;

/** `SmallSceneryObject.flags` bits (`OpenRCT2::SmallSceneryFlag`). */
export const SmallSceneryFlag = {
  FULL_TILE: 1 << 0,
  REQUIRES_FLAT: 1 << 2,
  ROTATABLE: 1 << 3,
  CAN_WITHER: 1 << 5,
  CAN_BE_WATERED: 1 << 6,
  DIAGONAL: 1 << 8,
  PRIMARY: 1 << 10,
  IS_FOUNTAIN: 1 << 11,
  IS_CUPID_FOUNTAIN: 1 << 12,
  IS_STACKABLE: 1 << 17,
  SECONDARY: 1 << 19,
  NO_SUPPORTS: 1 << 20,
  SUPPORTS_ABOVE: 1 << 23,
  HALF_TILE: 1 << 24,
  THREE_QUARTERS: 1 << 25,
  /** Added by OpenRCT2; every stock tree carries it. */
  IS_TREE: 1 << 28,
  TERTIARY: 1 << 29,
} as const;

/** Wall flags (`WallSceneryEntry.h`). Their bits differ from small scenery. */
export const WallSceneryFlag = {
  PRIMARY: 1 << 0,
  CANNOT_BUILD_ON_SLOPE: 1 << 2,
  IS_DOOR: 1 << 4,
  SECONDARY: 1 << 6,
  TERTIARY: 1 << 7,
} as const;

/** Large scenery flags (`LargeSceneryEntry.h`). */
export const LargeSceneryFlag = {
  PRIMARY: 1 << 0,
  SECONDARY: 1 << 1,
  TERTIARY: 1 << 6,
  HIDE_PRIMARY: 1 << 7,
  HIDE_SECONDARY: 1 << 8,
} as const;

/** `ridesetsetting` value bits when `setting === RideSetSetting.DEPARTURE` (`Ride.h`). */
export const RideDepartFlag = {
  WAIT_FOR_LOAD_MASK: 7,
  WAIT_FOR_LOAD: 1 << 3,
  LEAVE_WHEN_ANOTHER_ARRIVES: 1 << 4,
  SYNCHRONISE_WITH_ADJACENT_STATIONS: 1 << 5,
  WAIT_FOR_MINIMUM_LENGTH: 1 << 6,
  WAIT_FOR_MAXIMUM_LENGTH: 1 << 7,
  /** Wait for any load + synchronise with adjacent stations. */
  DEFAULT_SYNC: (1 << 5) | (1 << 3) | 4,
} as const;

/** `ridesetappearance.type` (`OpenRCT2::GameActions::RideSetAppearanceType`). */
export const RideSetAppearanceType = {
  TRACK_COLOUR_MAIN: 0,
  TRACK_COLOUR_ADDITIONAL: 1,
  TRACK_COLOUR_SUPPORTS: 2,
  VEHICLE_COLOUR_BODY: 3,
  VEHICLE_COLOUR_TRIM: 4,
  VEHICLE_COLOUR_TERTIARY: 5,
  VEHICLE_COLOUR_SCHEME: 6,
  ENTRANCE_STYLE: 7,
  SELLING_ITEM_COLOUR_IS_RANDOM: 8,
} as const;

/** Standard 0..31 `OpenRCT2::Drawing::Colour` indices (`Colour.h`). */
export const RctColour = {
  BLACK: 0,
  GREY: 1,
  WHITE: 2,
  DARK_PURPLE: 3,
  LIGHT_PURPLE: 4,
  BRIGHT_PURPLE: 5,
  DARK_BLUE: 6,
  LIGHT_BLUE: 7,
  ICY_BLUE: 8,
  DARK_WATER: 9,
  LIGHT_WATER: 10,
  SATURATED_GREEN: 11,
  DARK_GREEN: 12,
  MOSS_GREEN: 13,
  BRIGHT_GREEN: 14,
  OLIVE_GREEN: 15,
  DARK_OLIVE_GREEN: 16,
  BRIGHT_YELLOW: 17,
  YELLOW: 18,
  DARK_YELLOW: 19,
  LIGHT_ORANGE: 20,
  DARK_ORANGE: 21,
  LIGHT_BROWN: 22,
  SATURATED_BROWN: 23,
  DARK_BROWN: 24,
  SALMON_PINK: 25,
  BORDEAUX_RED: 26,
  SATURATED_RED: 27,
  BRIGHT_RED: 28,
  DARK_PINK: 29,
  BRIGHT_PINK: 30,
  LIGHT_PINK: 31,
} as const;
