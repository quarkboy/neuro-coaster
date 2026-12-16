import type { TileXY } from "./coords.ts";
import type { EditActor } from "./actions.ts";

export interface ParkDate {
  year: number;
  /** 0-based month index within RCT2's 8-month year (0 = March .. 7 = October). */
  month: number;
  day: number;
  ticksElapsed: number;
  monthTicks: number;
}

export interface ScenarioInfo {
  name: string;
  filename: string;
  status: "inProgress" | "completed" | "failed";
  objectiveType: string;
  objectiveGuests: number;
  objectiveParkValue: number;
  objectiveYear: number;
  objectiveLength?: number;
  /** Hundredths of an excitement point. */
  objectiveExcitement?: number;
  /** Tenths of a dollar. */
  objectiveMonthlyIncome?: number;
}

export interface WeatherSummary {
  current: string;
  temperature: number;
}

export interface PingResult {
  protocolVersion: number;
  pluginVersion: string;
  apiVersion: number;
  hasUi: boolean;
  gameMode: string;
  gameSpeed: number;
  paused: boolean;
  parkName: string;
  players?: Array<{ id: number; name: string }>;
}

export interface CampaignRow {
  type: number;
  weeksLeft: number;
  weeklyCost: number;
  rideId?: number;
}

export interface AttendanceWeek {
  entries: number;
  net: number;
  guests: number;
  rating: number;
  campaigns?: CampaignRow[];
  changes: string[];
  popular: { id: number; name: string; visits: number }[];
}

export interface AttendanceSummary {
  admissions: number;
  weeks: AttendanceWeek[];
  campaigns?: CampaignRow[];
  marketingSpend: number;
  previousMarketingSpend?: number;
  noMoney: boolean;
  marketingForbidden: boolean;
}

export interface RetentionSummary {
  navigation: {
    lost: number;
    exit: number;
    destination: number;
    targets: { id: number; count: number }[];
    unhappy: number;
    hungry: number;
    thirsty: number;
    wantHome: number;
    unhappyHungry: number;
    unhappyHome: number;
  };
  unhappy: number;
  happy: number;
  noCash: number;
  lowCash: number;
  wantHome: number;
  longWait: number;
  cannotAfford: number;
  priceObjections: number;
  products: { product: string; count: number }[];
  rideFeedback: { id: number; expensive: number; unaffordable: number; goodValue: number; waits: number }[];
}

export interface ParkSnapshot {
  attendance?: AttendanceSummary;
  gameSpeed: number;
  paused: boolean;
  date: ParkDate;
  parkName: string;
  parkOpen: boolean;
  rules?: {
    gatePrice: boolean;
    ridePrices: boolean;
    restrictions: string[];
    warningDays: number;
  };
  ledger?: {
    gate?: number;
    running?: number;
    wages?: number;
    marketing?: number;
    interest?: number;
    research?: number;
    tickets: number;
    shopSales: number;
    shopStock: number;
    foodSales: number;
    foodStock: number;
  }[];
  cash: number;
  bankLoan: number;
  maxBankLoan: number;
  parkValue: number;
  companyValue: number;
  rating: number;
  guests: number;
  entranceFee: number;
  mapSize: { x: number; y: number };
  scenario: ScenarioInfo;
  weather: WeatherSummary;
}

export interface RideSummary {
  id: number;
  name: string;
  type: number;
  classification: string;
  status: string;
  price: number[];
  excitement: number;
  intensity: number;
  nausea: number;
  runningCost: number;
  totalProfit: number;
  totalCustomers: number;
  downtime: number;
  maintenance?: {
    inspectionInterval: number;
    reliability: number;
    empty: boolean;
    departFlags: number;
    minWait: number;
    maxWait: number;
  };
  lengthMetres?: number;
  indestructibleTrack?: boolean;
  brokenDown?: boolean;
  crashed?: boolean;
  owner?: EditActor;
  colourScheme?: {
    main: number;
    additional: number;
    supports: number;
  };
  stations: Array<{
    x: number;
    y: number;
    z: number;
    /** Station slot used by queue path elements. */
    stationIndex?: number;
    queueMinutes?: number;
    hasEntrance: boolean;
    hasExit: boolean;
    entrance?: { x: number; y: number; z: number; direction: number };
    exit?: { x: number; y: number; z?: number; direction?: number };
  }>;
  /** How the ride is set up to run; what a simulation of it has to be given. */
  operation?: RideOperation;
}

export interface RideOperation {
  /** Index of the ride's vehicle object (`ride.object.index`). */
  objectIndex: number;
  /** `RideMode` code. */
  mode: number;
  /** Chain lift speed in mph. */
  liftHillSpeed: number;
  /** Trains on the track; absent while the ride has none (never opened or tested). */
  numTrains?: number;
  numCarsPerTrain?: number;
}

export interface LoadedObjectSummary {
  type: string;
  index: number;
  identifier: string;
  name: string;
  rideTypes?: number[];
  shopItem?: number;
  shopItemSecondary?: number;
  flags?: number;
  price?: number;
  height?: number;
  /** Live research and scenario availability on patched builds. */
  availableToBuild?: boolean;
  isSign?: boolean;
  /** Native world-unit offsets, in sequence order. */
  footprint?: Array<{ x: number; y: number; z: number; zClearance: number }>;
  sceneryGroups?: string[];
  items?: string[];
}

export type TileSpanKind =
  | "path"
  | "track"
  | "small_scenery"
  | "large_scenery"
  | "entrance"
  | "wall"
  | "banner";

/** Vertical extent occupied by one non-surface element on a tile (world Z units). */
export interface TileSpan {
  /** Engine collision bits. Missing masks are conservatively treated as full. */
  mask?: number;
  object?: number;
  kind: TileSpanKind;
  baseZ: number;
  clearanceZ: number;
}

export interface PathLayer {
  queueRideId?: number;
  queueStation?: number;
  /** Loaded footpath addition index on this specific level. Zero is valid. */
  pathAdditionIndex?: number;
  pathHasBin?: boolean;
  pathHasAddition?: boolean;
  pathAdditionBroken?: boolean;
  pathZ: number;
  pathIsQueue: boolean;
  pathSlopeDir: number | null;
  pathEdges: number;
}

export interface TileSummary extends PathLayer {
  x: number;
  y: number;
  surfaceZ: number;
  slope: number;
  waterHeight: number;
  owned: boolean;
  hasRights: boolean;
  landForSale?: boolean;
  rightsForSale?: boolean;
  hasPath: boolean;
  /** Connections above the lowest path, which remains the default summary. */
  upperPaths?: PathLayer[];
  hasTrack: boolean;
  /** Small or large scenery stands here. */
  hasScenery: boolean;
  hasEntrance: boolean;
  /** Small scenery (trees, shrubs, ornaments) stands here: what `clearscenery` for small scenery removes. */
  hasSmallScenery?: boolean;
  /** Object indices of placed small scenery, including multiple quarters. */
  smallSceneryIndices?: number[];
  /** Agent-owned elements, independently addressable by height, quadrant and object. */
  decorations?: OwnedDecoration[];
  /** Convenience alias when exactly one decoration is owned. */
  decoration?: OwnedDecoration;
  features?: SceneryFeature[];
  walls?: WallSummary[];
  wallEdges?: number;
  isParkEntrance?: boolean;
  /**
   * Every non-surface element stacked on this tile with its Z extent. The
   * `has*` / `path*` fields above are the 2D summary the path and site planners use;
   * 3D searches (track routing, bridges, tunnels) read `spans`.
   */
  spans?: TileSpan[];
}

export interface GuestThoughtSummary {
  type: string;
  item: number;
  count: number;
}

export interface GuestHeatCell {
  cellX: number;
  cellY: number;
  count: number;
  /** Guests here who are tired or nauseous, counted once. */
  needRest?: number;
  hungry?: number;
  thirsty?: number;
  navigation?: number;
}

export interface SampleGuestInfo {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  /** Reports navigation trouble in a visible thought. */
  isLost: boolean;
  topThought?: string;
}

export interface GuestsSummary {
  retention?: RetentionSummary;
  totalInPark: number;
  /** Guests reporting navigation trouble, one count per guest. */
  lostCount: number;
  hungryCount: number;
  thirstyCount: number;
  toiletCount: number;
  tiredCount: number;
  nauseousCount: number;
  topThoughts: GuestThoughtSummary[];
  litter?: LitterSummary[];
  heatCells: GuestHeatCell[];
  sampleGuests: SampleGuestInfo[];
}

/** Game ticks in one park month. */
export const TICKS_PER_MONTH = 16384;
export const TICKS_PER_WEEK = TICKS_PER_MONTH / 4;
/** Litter counts as persistent a week after this session first saw it. */
export const PERSISTENT_LITTER_TICKS = TICKS_PER_WEEK;
export interface LitterSummary extends TileXY {
  observationId?: number;
  observedTicks?: number;
  z?: number;
  vomit?: boolean;
}

/** How a staff member's patrol is decided: by the planner, as an explicit area, or not at all (they roam). */
export type PatrolMode = "auto" | "manual" | "roam";

export interface StaffSummary {
  id: number;
  name: string;
  staffType: "handyman" | "mechanic" | "security" | "entertainer";
  x: number;
  y: number;
  orders: number;
  patrol?: TileXY[];
  patrolMode?: PatrolMode;
  litterSwept?: number;
  gardensWatered?: number;
  binsEmptied?: number;
}

export interface InventedRideInfo {
  category: string;
  rideType: number;
  objectIndex: number;
  identifier: string;
  legacyIdentifier?: string;
  name: string;
}

export interface ResearchSummary {
  funding: number;
  priorities: string[];
  inventedRides: InventedRideInfo[];
}

/** Geometry of one track piece type, as returned by `context.getTrackSegment`. */
export interface TrackSegmentInfo {
  onlyAboveGround?: boolean;
  onlyUnderwater?: boolean;
  type: number;
  beginZ: number;
  endZ: number;
  endX: number;
  endY: number;
  beginDirection: number;
  endDirection: number;
  elements: Array<{ x: number; y: number; z: number }>;
}

/** One placed track origin piece on the live map (`sequence === 0`). */
export interface RideTrackPieceInfo {
  rideId: number;
  type: number;
  /** World coordinates (`tileToWorld(tx)`). */
  x: number;
  y: number;
  z: number;
  direction: number;
  station: number | null;
  hasChain: boolean;
  brakeSpeed: number;
}

export interface ZoneSummary {
  id: number;
  name: string;
  centerX: number;
  centerY: number;
  rideIds: number[];
  buildableTiles: number;
  drainableTiles?: number;
  trafficScore: number;
}

export interface SceneryFeature extends WallSummary {
  type: "large_scenery" | "banner" | "wall";
  x: number;
  y: number;
  bannerId?: number;
  text?: string;
  noEntry?: boolean;
}

export interface WallSummary extends Omit<OwnedDecoration, "quadrant"> {
  owned: boolean;
}

export interface OwnedDecoration {
  object: number;
  z: number;
  quadrant: number;
  direction: number;
  primaryColour: number;
  secondaryColour: number;
  tertiaryColour: number;
}
