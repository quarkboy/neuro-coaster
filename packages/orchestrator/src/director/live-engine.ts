import { SavedDesignMisses } from "./coaster-discovery.ts";
import { repairPrompt } from "./live/diversions.ts";
import { COST_MARGIN } from "./build-executor.ts";
import { formatDollars } from "./currency.ts";
import { clearForBuild, clearingLabel } from "./live/vegetation.ts";
import { countZoneBuildableTiles } from "../solver/terraform.ts";
import { CoasterTestWatch } from "./scenario.ts";
import { RideWatch } from "../solver/ride-operations.ts";
import { serviceRide, type ServiceRequest } from "./live/service.ts";
import { LandDesk, type LandRequest } from "./live/land.ts";

import { pathWarning, listPaths, managePaths, type PathHistory } from "./live/paths.ts";
import { requestPatrols } from "./live/patrols.ts";
import { assistHotspot } from "./live/cleanup.ts";
import { ParkWork } from "./live/work.ts";
import { CleaningHistory } from "../world/cleaning-history.ts";
import { cleaningGraph, cleaningCoverage, litterAccess } from "../world/handyman.ts";
import { RideDraft } from "./live/ride-draft.ts";
import type { GameSpeed, HudStateParams, ZoneSummary } from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { CoasterTuneOptions } from "../coaster/operating-modes.ts";
import type { Stage } from "../stage/stage.ts";
import { analyzePark } from "../world/analyzer.ts";
import type { WorldModel } from "../world/world-model.ts";
import type {
  ActionExecutionFeedback,
  CoasterDraftFeedback,
  CommitSiteFeedback,
  CommitSiteOptions,
  CrisisEvent,
  DirectorEngine,
  PlacementMenu,
  SiteProposal,
} from "./engine.ts";
import { focusCamera } from "./live/camera-target.ts";
import { EngineCatalog } from "./live/catalog.ts";
import { CoasterDrafts } from "./live/coaster-drafts.ts";
import { commitBuildPlan } from "./live/commit.ts";
import { SceneRunner, type LiveContext } from "./live/context.ts";
import { listAvailableSceneryStyles, sceneryMenu } from "../solver/scenery.ts";
import * as landscaping from "./live/landscaping.ts";
import * as management from "./live/management.ts";
import { listBuildCatalog, payloadOf, proposeSites } from "./live/proposals.ts";
import type { BuildMenuOption } from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { BuildCategory } from "./schemas.ts";

interface LiveDirectorEngineOptions {
  client: IpcClient;
  world: WorldModel;
  stage: Stage;
  /** Directory holding the RCT2 `.TD6` track designs. */
  tracksDir: string;
  /** Directory where newly exported custom `.td6` track designs are saved. */
  savedTracksDir?: string;
  /** Optional multi-agent identity for soft site reservations & attribution. */
  agentId?: string;
  agentName?: string;
}

/**
 * `DirectorEngine` backed by a running OpenRCT2 instance.
 *
 * This class is the table of contents: it owns the little state the engine
 * has (the open placement menu's stage hold, the coaster draft) and passes
 * everything else to the modules in `live/`, one per concern:
 *
 * - `proposals.ts`: what can be built and where (one entry per build category)
 * - `commit.ts`: building a chosen site, replanning in place if the map changed
 * - `coaster-drafts.ts`: the custom coaster being drafted
 * - `management.ts`: rides, staff, money, guests, crises, game clock
 * - `landscaping.ts`: path furniture, scenery, terrain
 * - `camera-target.ts`: where `focus_camera` looks
 * - `catalog.ts`, `context.ts`: shared park data and how actions are shown
 */
export class LiveDirectorEngine implements DirectorEngine {
  readonly work = new ParkWork();
  private readonly savedDesignMisses = new SavedDesignMisses();
  private readonly cleaningHistory = new CleaningHistory();
  private readonly ctx: LiveContext;
  private rideDraft?: RideDraft;
  private creatingRideId?: number;

  private get constructionRideId() {
    return this.creatingRideId ?? this.rideDraft?.id ?? this.coaster.rideId;
  }
  private readonly coaster: CoasterDrafts;
  private readonly menuReservationId: string;
  private hasMenuReservation = false;
  /** Keeps the auto-camera off the candidate sites while a placement menu is open. */
  private releasePlacementHold: (() => void) | null = null;

  constructor(options: LiveDirectorEngineOptions) {
    const { client, world, stage } = options;
    this.ctx = {
      client,
      world,
      stage,
      catalog: new EngineCatalog(client, options.tracksDir, options.savedTracksDir),
      work: this.work,
      scenes: new SceneRunner(client, stage),
      ...(options.agentId ? { agentId: options.agentId } : {}),
      ...(options.agentName ? { agentName: options.agentName } : {}),
    };
    this.menuReservationId = `menu:${options.agentId ?? "default"}`;
    this.coaster = new CoasterDrafts(this.ctx);
  }

  maintainPatrols() {
    return this.ctx.scenes.scene("patrol zones", () => management.rebalanceStaffPatrolZones(this.ctx));
  }

  assistHotspot(workerId: number, zone: ZoneSummary) {
    return this.ctx.scenes.scene("temporary cleanup", () => assistHotspot(this.ctx, workerId, zone));
  }

  async refreshWorld(): Promise<DirectorWorldView> {
    const { client, world, catalog } = this.ctx;
    const atStart = this.constructionRideId;
    const [loadedCatalog, snapshot, rides, guests, staff, research, grid] = await Promise.all([
      catalog.loadScenery().catch(() => null),
      client.getSnapshot(),
      client.getRides(),
      client.getGuestsSummary(),
      client.getStaff(),
      client.getResearch(),
      world.getGrid(),
    ]);
    // A refresh can span the final motor click. Do not diagnose a partial
    // snapshot as a finished ride, even if the builder just released it.
    const constructionRideId = this.constructionRideId ?? atStart;
    const analysis = analyzePark(snapshot, rides, guests, grid);
    for (const zone of analysis.zones) zone.drainableTiles = countZoneBuildableTiles(grid, zone).drainableTiles;
    const availableSceneryStyles = loadedCatalog
      ? listAvailableSceneryStyles(loadedCatalog.smallScenery, loadedCatalog.sceneryGroups, loadedCatalog.walls, loadedCatalog.features)
      : [];
    const view: DirectorWorldView = {
      snapshot,
      rides,
      guests,
      staff,
      research,
      analysis,
      constructionRideId,
      operations: this.rideWatch.report(grid, rides.filter(r => r.id !== constructionRideId), snapshot, staff),
      pathWarning: pathWarning(this.pathHistory, grid, snapshot.parkName, snapshot.date.ticksElapsed, guests),
      sanitation: this.cleaningHistory.report(snapshot.parkName, snapshot.date.ticksElapsed, guests, staff, analysis.zones),
      litterAccess: litterAccess(grid, guests, analysis.zones),
      cleaning: cleaningCoverage(cleaningGraph(grid,rides,guests),staff,analysis.zones),
      availableSceneryStyles,
    };
    view.overdueTests = this.testWatch.observe(view);
    return view;
  }

  // --- Placement -----------------------------------------------------------

  listBuildCatalog(category: BuildCategory, world: DirectorWorldView): Promise<BuildMenuOption[]> {
    return listBuildCatalog(this.ctx, category, world);
  }

  async proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
    opts?: { syncWithRideId?: number; preferTunnels?: boolean },
  ): Promise<{ itemName: string; proposals: SiteProposal[]; feedback?: string }> {
    const result = await proposeSites(this.ctx, category, option, world, opts);
    if (category === "prebuilt_coaster" && this.savedDesignMisses.observe(
      world.snapshot.parkName, world.snapshot.date.ticksElapsed, !!result.noFit,
    )) {
      const options = await this.listBuildCatalog("custom_coaster", world);
      if (options.length) {
        result.feedback = (result.feedback ?? `No valid build sites found for ${result.itemName}.`) +
          ' Another option is start_build(category="custom_coaster"). Pick a station and route suggested sections around obstacles.';
      }
    }
    if (result.proposals.length > 0) {
      this.releasePlacementHold ??= this.ctx.stage.hold("placement menu", "waiting");
      if (typeof this.ctx.client.reserveSite === "function") {
        const tiles = result.proposals.flatMap((p) => p.tiles);
        this.hasMenuReservation = true;
        await this.ctx.client
          .reserveSite({
            reservationId: this.menuReservationId,
            tiles,
            label: result.itemName,
            ttlMs: 90_000,
          })
          .catch(() => {});
      }
    }
    return result;
  }

  async previewSite(proposal: SiteProposal): Promise<void> {
    await this.ctx.stage.focus(proposal.focus);
  }

  async endPlacement(): Promise<void> {
    this.releasePlacementHold?.();
    this.releasePlacementHold = null;
    if (this.hasMenuReservation) {
      this.hasMenuReservation = false;
      if (typeof this.ctx.client.releaseSite === "function") {
        await this.ctx.client.releaseSite(this.menuReservationId).catch(() => {});
      }
    }
    await this.ctx.stage.setHighlight([]);
  }

  async commitSite(menu: PlacementMenu, proposal: SiteProposal, opts: CommitSiteOptions): Promise<CommitSiteFeedback> {
    try {
      return await this.buildSite(menu, proposal, {
        ...opts,
        onRideCreated: id => {
          this.creatingRideId = id;
          opts.onRideCreated?.(id);
        },
      });
    } finally {
      this.creatingRideId = undefined;
    }
  }

  private async buildSite(menu: PlacementMenu, proposal: SiteProposal, opts: CommitSiteOptions): Promise<CommitSiteFeedback> {
    const payload = payloadOf(proposal);
    if (menu.category === "prebuilt_coaster" && proposal.cost > 0) {
      const { cash, attendance } = await this.ctx.client.getSnapshot();
      if (!attendance?.noMoney && proposal.cost + COST_MARGIN > cash) {
        return { ok: false, message: `Need ~${formatDollars(proposal.cost + COST_MARGIN)} with margin for ${menu.itemName}, have ${formatDollars(cash)}.` };
      }
    }
    if (payload.clearance) {
      const reason = await clearForBuild(this.ctx,payload.clearance,payload.revision,proposal.tiles);
      if (reason) return {ok:false,message:reason};
      payload.revision = this.ctx.world.getRevision();
    }
    if (payload.kind === "build_plan" && payload.interactive) {
      if (this.rideDraft) return Promise.resolve({ok:false,message:"Finish or scrap the current ride."});
      return RideDraft.start(this.ctx,payload,opts).then(({session,feedback}) => {
        this.rideDraft = session;
        return feedback;
      }).catch(error => ({ok:false,message:String(error)}));
    }
    const result = await (payload.kind === "custom_coaster_station"
      ? this.coaster.start(menu, proposal, payload, opts)
      : commitBuildPlan(this.ctx, menu, proposal, payload, opts));
    if (payload.clearance) result.message += " Land cleared first ("+clearingLabel(payload.clearance)+").";
    return result;
  }

  async editRideDraft(stepId: number, move: string, name?: string): Promise<CommitSiteFeedback> {
    if (!this.rideDraft) return {ok:false,message:"No active ride draft."};
    const feedback = await this.rideDraft.edit(stepId,move,name);
    if (feedback.ok && feedback.rideId !== undefined) feedback.message += await requestPatrols(this.ctx);
    if (!feedback.rideDraft) this.rideDraft = undefined;
    return feedback;
  }

  // --- Custom coaster draft --------------------------------------------------

  addCoasterElement(choice: number): Promise<CoasterDraftFeedback> {
    return this.coaster.addElement(choice);
  }

  undoCoasterElements(count: number): Promise<CoasterDraftFeedback> {
    return this.coaster.undoElements(count);
  }

  tuneCoaster(opts: CoasterTuneOptions): Promise<CoasterDraftFeedback> {
    return this.coaster.tune(opts);
  }

  applyCoasterFix(fixId: number): Promise<CoasterDraftFeedback> {
    return this.coaster.applyFix(fixId);
  }

  finishCoaster(opts: Parameters<DirectorEngine["finishCoaster"]>[0]): Promise<CoasterDraftFeedback> {
    return this.coaster.finish(opts);
  }

  scrapCoaster(): Promise<ActionExecutionFeedback> {
    return this.coaster.scrap();
  }

  // --- Management ------------------------------------------------------------

  updateRide(opts: Parameters<DirectorEngine["updateRide"]>[0]): Promise<ActionExecutionFeedback> {
    return management.updateRide(this.ctx, opts);
  }

  demolishRide(rideId: number): Promise<ActionExecutionFeedback> {
    return management.demolishRide(this.ctx, rideId);
  }

  private readonly pathHistory: PathHistory = new Map();

  async listPaths() {
    return listPaths(this.ctx, this.pathHistory);
  }

  repairPrompt() { return repairPrompt(this.ctx); }

  managePaths(action: "close" | "reopen" | "remove" | "reconnect", id: string) {
    return this.ctx.scenes.scene("paths", () => managePaths(this.ctx, action, id, this.pathHistory));
  }

  manageStaff(opts: Parameters<DirectorEngine["manageStaff"]>[0]): Promise<ActionExecutionFeedback> {
    return management.manageStaff(this.ctx, opts);
  }

  manageFinances(opts: Parameters<DirectorEngine["manageFinances"]>[0]): Promise<ActionExecutionFeedback> {
    return management.manageFinances(this.ctx, opts);
  }

  guestAction(opts: Parameters<DirectorEngine["guestAction"]>[0]): Promise<ActionExecutionFeedback> {
    return management.guestAction(this.ctx, opts);
  }

  resolveCrisis(crisis: CrisisEvent, choice: number, world: DirectorWorldView): Promise<ActionExecutionFeedback> {
    return management.resolveCrisis(this.ctx, crisis, choice, world);
  }

  setGameSpeed(speed: GameSpeed): Promise<ActionExecutionFeedback> {
    return management.setGameSpeed(this.ctx, speed);
  }

  setPaused(paused: boolean): Promise<ActionExecutionFeedback & { changed: boolean }> {
    return management.setPaused(this.ctx, paused);
  }

  private readonly rideWatch = new RideWatch();
  private readonly testWatch = new CoasterTestWatch();

  serviceRide(request: ServiceRequest) {
    return serviceRide(this.ctx, request);
  }

  private readonly land = new LandDesk();

  manageLand(request: LandRequest): Promise<ActionExecutionFeedback> {
    return this.land.run(this.ctx, request);
  }

  setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    return management.setParkOpen(this.ctx, open);
  }

  // --- Landscaping -----------------------------------------------------------

  furnishArea(opts: Parameters<DirectorEngine["furnishArea"]>[0]): Promise<ActionExecutionFeedback> {
    return landscaping.furnishArea(this.ctx, opts);
  }

  async listScenery(style?: string) {
    return sceneryMenu(await this.ctx.catalog.loadScenery(), style);
  }

  decorateArea(opts: Parameters<DirectorEngine["decorateArea"]>[0]): Promise<ActionExecutionFeedback> {
    return landscaping.decorateArea(this.ctx, opts);
  }

  terraformZone(opts: Parameters<DirectorEngine["terraformZone"]>[0]): Promise<ActionExecutionFeedback> {
    return landscaping.terraformZone(this.ctx, opts);
  }

  // --- Camera and HUD --------------------------------------------------------

  focusCamera(opts: Parameters<DirectorEngine["focusCamera"]>[0]): Promise<ActionExecutionFeedback> {
    return focusCamera(this.ctx, opts);
  }

  async updateHud(params: HudStateParams): Promise<void> {
    await this.ctx.client.updateHud(params);
  }
}
