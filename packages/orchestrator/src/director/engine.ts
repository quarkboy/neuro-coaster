import type {
  AdCampaign,
  CameraFocusParams,
  GameSpeed,
  HudStateParams,
  ResearchFocus,
  TileXY,
  ZoneSummary,
} from "@neuro-coaster/protocol";
import type {
  CoasterBuilderView,
  CoasterTuneOptions,
  ColorTheme,
  DecorateDensity,
  CreativeOptions,
  DecorateLayout,
  DecorateMode,
  DecoratePlacement,
  DecorateTargetType,
  DraftResult,
  FurnishOptions,
  GroundStyle,
  TerraformOperation,
} from "./options.ts";
import type { BuildMenuOption } from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { BuildCategory } from "./schemas.ts";

/** One pre-verified place to build, as offered in a placement menu. */
export interface SiteProposal {
  choice: number;
  summary: string;
  /** Estimated cost in tenths of a dollar (0 when unknown). */
  cost: number;
  /** Where the camera looks to show this site (world coordinates). */
  focus: CameraFocusParams;
  /** Tiles the build would occupy, for highlighting. */
  tiles: TileXY[];
  /** Engine-private data needed to commit this proposal. */
  payload: unknown;
}

export interface PlacementMenu {
  menuId: number;
  category: BuildCategory;
  itemName: string;
  proposals: SiteProposal[];
}

export interface CrisisOption {
  choice: number;
  label: string;
}

export interface CrisisEvent {
  eventId: number;
  kind:
    | "rain"
    | "rain_ended"
    | "ride_breakdown"
    | "vehicle_crash"
    | "low_rating"
    | "low_cash"
    | "transport_opportunity";
  summary: string;
  options: CrisisOption[];
  defaultChoice: number;
  offerHandyman?: boolean;
  previousUmbrellaPrices?: ReadonlyMap<string, number>;
  umbrellaPriceTenths?: number;
  rideId?: number;
}

export interface ActionExecutionFeedback {
  ok: boolean;
  message: string;
}

export interface CommitSiteFeedback extends ActionExecutionFeedback {
  rideDraft?: import("./live/ride-draft.ts").RideDraftView;
  /** Built ride ID when a ride/attraction/station was created. */
  rideId?: number;
  /** Present when choosing a `custom_coaster` station enters `COASTER_BUILDER` mode. */
  coasterDraft?: CoasterBuilderView;
}

/** Feedback from an action on the custom coaster draft; `draft` is present while it stays open. */
export type CoasterDraftFeedback = DraftResult;

export const MAX_HANDYMAN_HIRES = 8;

export function staffCountError(action: StaffAction, count = 1, zoneId?: number): string | undefined {
  if (!Number.isInteger(count) || count < 1 || count > MAX_HANDYMAN_HIRES)
    return `Hire between 1 and ${MAX_HANDYMAN_HIRES} handymen at once.`;
  if (count > 1 && (action !== "hire_handyman" || zoneId !== undefined))
    return "For multiple hires use hire_handyman without zone_id so each worker gets a separate route.";
}

export const STAFF_ACTIONS = [
  "hire_handyman",
  "hire_mechanic",
  "hire_security",
  "hire_entertainer",
  "fire",
  "dispatch_mechanic", "clean_litter", "hire_cleanup", "rebalance_cleaners", "preview_patrol",
  "assign_patrol", "expand_patrol", "clear_patrol", "auto_patrol",
] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

export const RIDE_STATUSES = ["open", "close", "test"] as const;
export type RideStatusChange = (typeof RIDE_STATUSES)[number];

export const CAMERA_TARGETS = ["ride", "zone", "guest", "entrance"] as const;
export type CameraTargetType = (typeof CAMERA_TARGETS)[number];

export const GUEST_ACTIONS = ["rename", "drop_in_water", "move_to_zone"] as const;
export type GuestActionKind = (typeof GUEST_ACTIONS)[number];

export interface CommitSiteOptions {
  onRideCreated?: (rideId: number) => void;
  name?: string;
  priceTenths?: number;
  colorTheme?: ColorTheme;
  /** Aborts an in-progress build (shutdown); what was placed is rolled back. */
  signal?: AbortSignal;
}

/**
 * Everything the director can ask of the game. `ParkDirector` decides *what*
 * to do from Neuro's actions; an engine knows *how* to do it in OpenRCT2.
 * The live implementation is `LiveDirectorEngine`; tests substitute stubs.
 */
export interface DirectorEngine {
  listPaths?(): Promise<Awaited<ReturnType<typeof import("./live/paths.ts").listPaths>>>;
  repairPrompt?(): string | undefined;
  managePaths?(action: "close" | "reopen" | "remove" | "reconnect", id: string): Promise<ActionExecutionFeedback>;
  readonly work?: import("./live/work.ts").ParkWork;
  maintainPatrols?(): Promise<string>;
  assistHotspot?(workerId: number, zone: ZoneSummary): Promise<string>;
  refreshWorld(): Promise<DirectorWorldView>;
  listBuildCatalog(category: BuildCategory, world: DirectorWorldView): Promise<BuildMenuOption[]>;
  /** Finds sites, and shows them on stage (camera + highlight). */
  proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
    opts?: { syncWithRideId?: number; preferTunnels?: boolean },
  ): Promise<{ itemName: string; proposals: SiteProposal[]; feedback?: string }>;
  /** Moves the camera to one proposal of the open menu. */
  previewSite(proposal: SiteProposal): Promise<void>;
  /** Clears whatever `proposeSites` put on stage; called when a menu closes. */
  endPlacement(): Promise<void>;
  /** Builds exactly the chosen proposal, or fails; never relocates. */
  commitSite(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: CommitSiteOptions,
  ): Promise<CommitSiteFeedback>;
  editRideDraft?(stepId: number, move: string, name?: string): Promise<CommitSiteFeedback>;
  addCoasterElement(choice: number): Promise<CoasterDraftFeedback>;
  undoCoasterElements(count: number): Promise<CoasterDraftFeedback>;
  tuneCoaster(opts: CoasterTuneOptions): Promise<CoasterDraftFeedback>;
  applyCoasterFix(fixId: number): Promise<CoasterDraftFeedback>;
  finishCoaster(opts: {
    name: string;
    priceTenths?: number;
    colorTheme?: ColorTheme;
    openImmediately: boolean;
    saveTd6?: boolean;
    chaosEnabled?: boolean;
  }): Promise<CoasterDraftFeedback>;
  scrapCoaster(): Promise<ActionExecutionFeedback>;
  updateRide(opts: {
    rideId: number;
    status?: RideStatusChange;
    priceTenths?: number;
    name?: string;
  }): Promise<ActionExecutionFeedback>;
  demolishRide(rideId: number): Promise<ActionExecutionFeedback>;
  manageStaff(opts: {
    action: StaffAction;
    count?: number;
    staffId?: number;
    rideId?: number;
    zoneId?: number;
    world?: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    campaignWeeks?: number;
    researchFunding?: number;
    researchFocus?: ResearchFocus;
    adCampaign?: AdCampaign;
    rideId?: number;
  }): Promise<ActionExecutionFeedback>;
  furnishArea(opts: FurnishOptions & {
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  listScenery?(style?: string): Promise<string[]>;
  decorateArea(opts: CreativeOptions & {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    layout?: DecorateLayout;
    placement?: DecoratePlacement;
    signText?: string;
    mode?: DecorateMode;
    colorTheme?: ColorTheme;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  terraformZone(opts: {
    zoneId: number;
    operation: TerraformOperation;
    groundStyle?: GroundStyle;
    plantFocus?: TileXY;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  focusCamera(opts: {
    targetType: CameraTargetType;
    targetId?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  guestAction(opts: {
    guestId: number;
    action: GuestActionKind;
    name?: string;
    zoneId?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  resolveCrisis(
    crisis: CrisisEvent,
    choice: number,
    world: DirectorWorldView,
  ): Promise<ActionExecutionFeedback>;
  setGameSpeed(speed: GameSpeed): Promise<ActionExecutionFeedback>;
  setPaused(paused: boolean): Promise<ActionExecutionFeedback & { changed: boolean }>;
  serviceRide?(request: import("./live/service.ts").ServiceRequest): Promise<ActionExecutionFeedback>;
  manageLand?(request: import("./live/land.ts").LandRequest): Promise<ActionExecutionFeedback>;
  setParkOpen(open: boolean): Promise<ActionExecutionFeedback>;
  updateHud(params: HudStateParams): Promise<void>;
}
