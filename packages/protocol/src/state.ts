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
}

export interface WeatherSummary {
  climate: string;
  current: string;
  temperature: number;
  future: string;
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
}

export interface ParkSnapshot {
  hasUi: boolean;
  gameMode: string;
  gameSpeed: number;
  paused: boolean;
  date: ParkDate;
  parkName: string;
  parkOpen: boolean;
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
  rideCount: number;
  pluginTicks: number;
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
  colourScheme?: {
    main: number;
    additional: number;
    supports: number;
  };
  stations: Array<{
    x: number;
    y: number;
    z: number;
    hasEntrance: boolean;
    hasExit: boolean;
  }>;
}

export interface LoadedObjectSummary {
  type: string;
  index: number;
  identifier: string;
  legacyIdentifier?: string;
  name: string;
  rideTypes?: number[];
  shopItem?: number;
  shopItemSecondary?: number;
  flags?: number;
  price?: number;
  height?: number;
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
  kind: TileSpanKind;
  baseZ: number;
  clearanceZ: number;
}

export interface TileSummary {
  x: number;
  y: number;
  surfaceZ: number;
  slope: number;
  waterHeight: number;
  owned: boolean;
  hasRights: boolean;
  hasPath: boolean;
  pathZ: number;
  pathIsQueue: boolean;
  pathSlopeDir: number | null;
  pathEdges: number;
  hasTrack: boolean;
  hasScenery: boolean;
  hasEntrance: boolean;
  wallEdges?: number;
  isParkEntrance?: boolean;
  pathHasAddition?: boolean;
  pathAdditionBroken?: boolean;
  /**
   * Every non-surface element stacked on this tile with its Z extent. The
   * `has*` / `path*` fields above are the 2D summary the Phase 1 solver uses;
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
}

export interface SampleGuestInfo {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  isLost: boolean;
  topThought?: string;
}

export interface GuestsSummary {
  totalInPark: number;
  lostCount: number;
  hungryCount: number;
  thirstyCount: number;
  toiletCount: number;
  tiredCount: number;
  nauseousCount: number;
  topThoughts: GuestThoughtSummary[];
  heatCells: GuestHeatCell[];
  sampleGuests: SampleGuestInfo[];
}

export interface StaffSummary {
  id: number;
  name: string;
  staffType: "handyman" | "mechanic" | "security" | "entertainer";
  x: number;
  y: number;
  z: number;
  orders: number;
}

export interface InventedRideInfo {
  category: string;
  rideType: number;
  objectIndex: number;
  identifier: string;
  legacyIdentifier?: string;
  name: string;
  shopItem?: number;
  shopItemSecondary?: number;
}

export interface ResearchSummary {
  funding: number;
  priorities: string[];
  inventedRides: InventedRideInfo[];
}

/** Geometry of one track piece type, as returned by `context.getTrackSegment`. */
export interface TrackSegmentInfo {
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
  rideType: number;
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
  trafficScore: number;
}
