/**
 * Named OpenRCT2 `v0.5.7` engine constants used in `GameAction` arguments and
 * state readouts. Values are verified against the pinned sources
 * (`ride/Ride.h`, `ride/ted/TrackElemType.h`, `actions/**`); keep them in step
 * with `openrct2/PIN.txt` when rebasing.
 */

/** `ride_type` ids for the flat rides, stalls and facilities the solver can place. */
export const RideType = {
  SPIRAL_SLIDE: 21,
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
  CASH_MACHINE: 45,
  TWIST: 46,
  HAUNTED_HOUSE: 47,
  FIRST_AID: 48,
  CIRCUS: 49,
  FLYING_SAUCERS: 70,
  CROOKED_HOUSE: 71,
  MAGIC_CARPET: 77,
  ENTERPRISE: 81,
} as const;

/** `TrackElemType` values from OpenRCT2 `TrackElemType.h`. */
export const TrackElemType = {
  // Station & flat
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

  // Turns & banking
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
  LEFT_CORKSCREW_UP: 58,
  RIGHT_CORKSCREW_UP: 59,
  LEFT_CORKSCREW_DOWN: 60,
  RIGHT_CORKSCREW_DOWN: 61,

  // Helices
  LEFT_HALF_BANKED_HELIX_UP_SMALL: 87,
  RIGHT_HALF_BANKED_HELIX_UP_SMALL: 88,
  LEFT_HALF_BANKED_HELIX_DOWN_SMALL: 89,
  RIGHT_HALF_BANKED_HELIX_DOWN_SMALL: 90,
  LEFT_HALF_BANKED_HELIX_UP_LARGE: 91,
  RIGHT_HALF_BANKED_HELIX_UP_LARGE: 92,
  LEFT_HALF_BANKED_HELIX_DOWN_LARGE: 93,
  RIGHT_HALF_BANKED_HELIX_DOWN_LARGE: 94,

  // Speed control & specials
  BRAKES: 99,
  BOOSTER: 100,
  ON_RIDE_PHOTO: 114,
  BLOCK_BRAKES: 216,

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
  LIM_POWERED_LAUNCH: 23,
  CONTINUOUS_CIRCUIT_BLOCK_SECTIONED: 34,
  POWERED_LAUNCH: 35,
  POWERED_LAUNCH_BLOCK_SECTIONED: 36,
} as const;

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
  half_price: 2,
  food_voucher: 3,
  park_ads: 4,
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
