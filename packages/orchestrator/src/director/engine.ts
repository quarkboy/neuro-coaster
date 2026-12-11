import type {
  AdCampaign,
  CameraFocusParams,
  GameSpeed,
  HudStateParams,
  ResearchFocus,
  TileXY,
} from "@neuro-coaster/protocol";
import type { CoasterBuilderView, CoasterModeName, CoasterTuneOptions } from "../coaster/session.ts";
import type { ColorTheme } from "../solver/color-themes.ts";
import type { DecorateDensity, DecorateTargetType } from "../solver/scenery.ts";
import type { GroundStyle, TerraformOperation } from "../solver/terraform.ts";
import type { FurnishItemKind, FurnishTargetType } from "../solver/upkeep.ts";
import type { BuildMenuOption, DirectorWorldView } from "./presenter.ts";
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
  kind: "rain" | "ride_breakdown" | "vehicle_crash" | "low_rating" | "low_cash";
  summary: string;
  options: CrisisOption[];
  defaultChoice: number;
  rideId?: number;
}

export interface ActionExecutionFeedback {
  ok: boolean;
  message: string;
}

export interface CommitSiteFeedback extends ActionExecutionFeedback {
  /** Present when choosing a `custom_coaster` station enters `COASTER_BUILDER` mode. */
  coasterDraft?: CoasterBuilderView;
}

export interface CoasterDraftFeedback extends ActionExecutionFeedback {
  /** Present whenever the custom coaster draft remains open after the action. */
  draft?: CoasterBuilderView;
}

export const STAFF_ACTIONS = [
  "hire_handyman",
  "hire_mechanic",
  "hire_security",
  "hire_entertainer",
  "fire",
] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

export const RIDE_STATUSES = ["open", "close", "test"] as const;
export type RideStatusChange = (typeof RIDE_STATUSES)[number];

export const CAMERA_TARGETS = ["ride", "zone", "guest", "entrance"] as const;
export type CameraTargetType = (typeof CAMERA_TARGETS)[number];

export const GUEST_ACTIONS = ["rename", "drop_in_water"] as const;
export type GuestActionKind = (typeof GUEST_ACTIONS)[number];

export interface CommitSiteOptions {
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
  refreshWorld(): Promise<DirectorWorldView>;
  listBuildCatalog(category: BuildCategory, world: DirectorWorldView): Promise<BuildMenuOption[]>;
  /** Finds sites, and shows them on stage (camera + highlight). */
  proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
    opts?: { syncWithRideId?: number },
  ): Promise<{ itemName: string; proposals: SiteProposal[] }>;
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
  manageStaff(opts: { action: StaffAction; staffId?: number }): Promise<ActionExecutionFeedback>;
  manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: ResearchFocus;
    adCampaign?: AdCampaign;
  }): Promise<ActionExecutionFeedback>;
  furnishArea(opts: {
    targetType: FurnishTargetType;
    targetId?: number;
    item: FurnishItemKind;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  decorateArea(opts: {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  terraformZone(opts: {
    zoneId: number;
    operation: TerraformOperation;
    groundStyle?: GroundStyle;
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
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  resolveCrisis(
    crisis: CrisisEvent,
    choice: number,
    world: DirectorWorldView,
  ): Promise<ActionExecutionFeedback>;
  setGameSpeed(speed: GameSpeed): Promise<ActionExecutionFeedback>;
  setPaused(paused: boolean): Promise<ActionExecutionFeedback>;
  setParkOpen(open: boolean): Promise<ActionExecutionFeedback>;
  updateHud(params: HudStateParams): Promise<void>;
}
