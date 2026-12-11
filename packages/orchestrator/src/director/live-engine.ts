import {
  AdCampaignType,
  ENTERTAINER_COSTUMES,
  ParkParameter,
  PatrolAreaMode,
  PeepPickupType,
  RESEARCH_FUNDING_NORMAL,
  ResearchCategoryBit,
  RideMode,
  RideModifyType,
  RideStatus,
  RideType,
  StaffOrders,
  StaffType,
  TILE_SIZE,
  TrackElemType,
  describeEngineError,
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CameraFocusParams,
  type CoasterRideSpec,
  type EngineActionCall,
  type ExecuteBatchResult,
  type GameSpeed,
  type HudStateParams,
  type InventedRideInfo,
  type LoadedObjectSummary,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { resolveFootpathStyle } from "../bridge/footpath-style.ts";
import type { IpcClient } from "../bridge/ipc-client.ts";
import {
  CoasterDraftSession,
  computePieceTimeline,
  describeStationSite,
  orderRideTrackPieces,
  planCustomCoasterStationSites,
  planSyncedParallelStationSites,
  type CoasterTuneOptions,
  type CustomCoasterStationSite,
  type SyncPartnerInfo,
} from "../coaster/index.ts";
import { bindStep, planBounds, withRideOptions, type BuildPlan } from "../solver/build-plan.ts";
import type { ColorTheme } from "../solver/color-themes.ts";
import { FLAT_RIDE_SPECS, planFlatRideAt, planFlatRideSites } from "../solver/flat-rides.ts";
import { planPathExpansions } from "../solver/path-expansion.ts";
import { pathTileToActionCall, type FootpathStyleConfig } from "../solver/pathfinder.ts";
import { planDecorateArea, type DecorateDensity, type DecorateTargetType } from "../solver/scenery.ts";
import { matchTd6ToInventedRide, planTd6At, planTd6Sites } from "../solver/td6-placement.ts";
import { scanTd6Directory, type ParsedTd6 } from "../solver/td6.ts";
import { planTerraformZone, type GroundStyle, type TerraformOperation } from "../solver/terraform.ts";
import { planTransportRideRoutes } from "../solver/transport.ts";
import { planFurnishArea, type FurnishItemKind, type FurnishTargetType } from "../solver/upkeep.ts";
import type { Stage } from "../stage/stage.ts";
import { analyzePark } from "../world/analyzer.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import type { WorldModel } from "../world/world-model.ts";
import { computeStaffPatrolAssignments } from "../world/zones.ts";
import { executeBuildPlan, type BuildResult } from "./build-executor.ts";
import type {
  ActionExecutionFeedback,
  CameraTargetType,
  CoasterDraftFeedback,
  CommitSiteFeedback,
  CommitSiteOptions,
  CrisisEvent,
  DirectorEngine,
  GuestActionKind,
  PlacementMenu,
  RideStatusChange,
  SiteProposal,
  StaffAction,
} from "./engine.ts";
import { formatDollars, type BuildMenuOption, type DirectorWorldView } from "./presenter.ts";
import type { BuildCategory } from "./schemas.ts";

/** Sites offered per placement menu. */
const MAX_PROPOSALS = 5;
/** Track designs listed per catalog page, smallest first. */
const MAX_COASTER_OPTIONS = 12;
/** Coaster proposals with the same rotation must be at least this far apart (tiles). */
const MIN_COASTER_PROPOSAL_SPACING = 4;
/** Proposals within this distance of the first are framed together by the camera (tiles). */
const FRAME_RADIUS_TILES = 16;
/** Umbrella price set by the "rain" crisis response (tenths of a dollar). */
const RAIN_UMBRELLA_PRICE = 200;
/** Loan taken by the "low cash" crisis response (tenths of a dollar). */
const LOW_CASH_LOAN = 20_000;
/** `parkmarketing.duration` in weeks. */
const AD_CAMPAIGN_WEEKS = 2;

const STAFF_HIRE = {
  hire_handyman: { type: StaffType.HANDYMAN, orders: StaffOrders.HANDYMAN_NO_MOWING, label: "Handyman" },
  hire_mechanic: { type: StaffType.MECHANIC, orders: StaffOrders.MECHANIC_ALL, label: "Mechanic" },
  hire_security: { type: StaffType.SECURITY, orders: StaffOrders.NONE, label: "Security Guard" },
  hire_entertainer: { type: StaffType.ENTERTAINER, orders: StaffOrders.NONE, label: "Entertainer" },
} as const;

const RIDE_STATUS_CODE: Record<RideStatusChange, number> = {
  open: RideStatus.OPEN,
  close: RideStatus.CLOSED,
  test: RideStatus.TESTING,
};

const CATALOG_CATEGORY: Partial<Record<BuildCategory, InventedRideInfo["category"]>> = {
  gentle_ride: "gentle",
  thrill_ride: "thrill",
  shop_stall: "shop",
};

interface StaticCatalog {
  td6Designs: ParsedTd6[];
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
  footpathAdditions: LoadedObjectSummary[];
  smallScenery: LoadedObjectSummary[];
  sceneryGroups: LoadedObjectSummary[];
  terrainSurfaces: LoadedObjectSummary[];
}

/** What a proposal needs to be built later, possibly on a map that has changed. */
type ProposalPayload =
  | {
      kind?: "build_plan";
      plan: BuildPlan;
      /** World-model revision the plan was made against. */
      revision: number;
      /** Plans the same build at the same site on a newer grid; null if it no longer fits. */
      replan: (grid: TileGrid) => BuildPlan | null;
    }
  | {
      kind: "custom_coaster_station";
      stationSite: CustomCoasterStationSite;
      revision: number;
      syncPartner?: SyncPartnerInfo;
    };

export interface LiveDirectorEngineOptions {
  client: IpcClient;
  world: WorldModel;
  stage: Stage;
  /** Directory holding the RCT2 `.TD6` track designs. */
  tracksDir: string;
  /** Directory where newly exported custom `.td6` track designs are saved. */
  savedTracksDir?: string;
}

/** `DirectorEngine` backed by a running OpenRCT2 instance. */
export class LiveDirectorEngine implements DirectorEngine {
  private readonly client: IpcClient;
  private readonly world: WorldModel;
  private readonly stage: Stage;
  private readonly tracksDir: string;
  private readonly savedTracksDir?: string;
  private catalog: Promise<StaticCatalog> | null = null;
  private coasterSpecCache = new Map<string, CoasterRideSpec | null>();
  private releasePlacementHold: (() => void) | null = null;
  private coasterDraft: CoasterDraftSession | null = null;
  private releaseCoasterHold: (() => void) | null = null;

  constructor(options: LiveDirectorEngineOptions) {
    this.client = options.client;
    this.world = options.world;
    this.stage = options.stage;
    this.tracksDir = options.tracksDir;
    this.savedTracksDir = options.savedTracksDir;
  }

  /** Per-park data that does not change during a session. */
  private staticCatalog(): Promise<StaticCatalog> {
    if (!this.catalog) {
      const loading = (async (): Promise<StaticCatalog> => {
        const [segments, pathStyle, addObjs, scObjs, grpObjs, surfObjs] = await Promise.all([
          this.client.getTrackSegments(),
          resolveFootpathStyle(this.client),
          this.client.getObjects("footpath_addition"),
          this.client.getObjects("small_scenery"),
          this.client.getObjects("scenery_group"),
          this.client.getObjects("terrain_surface"),
        ]);
        return {
          td6Designs: scanTd6Directory(this.tracksDir),
          segmentsByType: new Map(segments.map((s) => [s.type, s])),
          pathStyle,
          footpathAdditions: addObjs.objects,
          smallScenery: scObjs.objects,
          sceneryGroups: grpObjs.objects,
          terrainSurfaces: surfObjs.objects,
        };
      })();
      this.catalog = loading;
      loading.catch(() => {
        if (this.catalog === loading) this.catalog = null;
      });
    }
    return this.catalog;
  }

  async refreshWorld(): Promise<DirectorWorldView> {
    void this.staticCatalog().catch(() => {});
    const [snapshot, rides, guests, staff, research, grid] = await Promise.all([
      this.client.getSnapshot(),
      this.client.getRides(),
      this.client.getGuestsSummary(),
      this.client.getStaff(),
      this.client.getResearch(),
      this.world.getGrid(),
    ]);
    const analysis = analyzePark(snapshot, rides, guests, grid);
    return { snapshot, rides, guests, staff, research, analysis };
  }

  private async getCoasterSpec(rideType: number, rideObject: number): Promise<CoasterRideSpec | null> {
    const key = `${rideType}:${rideObject}`;
    if (this.coasterSpecCache.has(key)) {
      return this.coasterSpecCache.get(key) ?? null;
    }
    const { spec } = await this.client.coasterRideSpec({ rideType, rideObject });
    this.coasterSpecCache.set(key, spec);
    return spec;
  }

  async listBuildCatalog(category: BuildCategory, world: DirectorWorldView): Promise<BuildMenuOption[]> {
    if (category === "path_expansion") {
      return [{ number: 1, label: "Extend park footpath network" }];
    }

    if (category === "transport_ride") {
      const options: BuildMenuOption[] = [];
      for (const ride of world.research.inventedRides) {
        if (ride.category !== "transport") continue;
        const spec = await this.getCoasterSpec(ride.rideType, ride.objectIndex);
        if (!spec || !spec.hasTrack || !spec.modes.includes(RideMode.CONTINUOUS_CIRCUIT)) continue;
        if (
          !spec.supportedTrackTypes.includes(TrackElemType.BEGIN_STATION) ||
          !spec.supportedTrackTypes.includes(TrackElemType.LEFT_QUARTER_TURN_3_TILES)
        ) {
          continue;
        }
        options.push({
          number: options.length + 1,
          label: `${ride.name} (2-station transport loop)`,
          rideItem: ride,
        });
      }
      return options;
    }

    if (category === "custom_coaster") {
      const caps = await this.client.coasterCapabilities();
      if (!caps.available) return [];
      const options: BuildMenuOption[] = [];
      for (const ride of world.research.inventedRides) {
        if (ride.category !== "rollercoaster") continue;
        const spec = await this.getCoasterSpec(ride.rideType, ride.objectIndex);
        if (!spec || !spec.hasTrack || !spec.isCoaster) continue;
        if (!spec.flags.chainLift && !spec.flags.boosters) continue;
        options.push({
          number: options.length + 1,
          label: `${ride.name} (max ${Math.round(spec.maxHeight * 5)}ft${spec.flags.verticalLoop ? ", loops" : ""})`,
          rideItem: ride,
        });
      }
      return options;
    }

    if (category === "prebuilt_coaster") {
      const { td6Designs } = await this.staticCatalog();
      const matches: Array<{ td6: ParsedTd6; ride: InventedRideInfo }> = [];
      for (const td6 of td6Designs) {
        const ride = matchTd6ToInventedRide(td6, world.research.inventedRides);
        if (ride) matches.push({ td6, ride });
      }
      matches.sort((a, b) => a.td6.trackElements.length - b.td6.trackElements.length);
      return matches.slice(0, MAX_COASTER_OPTIONS).map(({ td6, ride }, i) => ({
        number: i + 1,
        label: `${td6.name} (${ride.name}, ${td6.spaceRequiredX}x${td6.spaceRequiredY}, E=${(td6.excitement / 100).toFixed(1)})`,
        rideItem: ride,
        td6Name: td6.name,
      }));
    }

    const wanted = CATALOG_CATEGORY[category];
    return world.research.inventedRides
      .filter((item) => item.category === wanted && FLAT_RIDE_SPECS[item.rideType])
      .map((item, i) => ({ number: i + 1, label: item.name, rideItem: item }));
  }

  async proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
    opts?: { syncWithRideId?: number },
  ): Promise<{ itemName: string; proposals: SiteProposal[] }> {
    const catalog = await this.staticCatalog();
    const grid = await this.world.getGrid();
    const revision = this.world.getRevision();
    const search = { existingRides: world.rides, heatCells: world.guests.heatCells };

    let itemName: string;
    let proposals: SiteProposal[];

    if (category === "path_expansion") {
      itemName = "Path Expansion";
      proposals = await this.proposePathExpansions(grid, catalog.pathStyle, revision);
    } else if (!option?.rideItem) {
      return { itemName: "Unknown", proposals: [] };
    } else if (category === "custom_coaster") {
      itemName = option.rideItem.name;
      proposals = await this.proposeCustomCoasterStationSites(
        grid,
        option.rideItem,
        catalog,
        revision,
        world,
        opts?.syncWithRideId,
      );
    } else if (category === "transport_ride") {
      itemName = option.rideItem.name;
      proposals = await this.proposeTransportSites(grid, option.rideItem, catalog, search, revision);
    } else if (category === "prebuilt_coaster") {
      const td6 = catalog.td6Designs.find((d) => d.name === option.td6Name);
      if (!td6) return { itemName: option.label, proposals: [] };
      itemName = td6.name;
      proposals = await this.proposeCoasterSites(grid, td6, option.rideItem, catalog, search, revision);
    } else {
      const item = option.rideItem;
      itemName = item.name;
      proposals = [];
      for (const { site, plan, elevated } of planFlatRideSites(grid, item, catalog.pathStyle, search)) {
        const anchor = { x: site.x, y: site.y, baseZ: site.baseZ, nearestPathZ: site.nearestPathZ, tiles: site.tiles };
        proposals.push(
          makeProposal(proposals.length + 1, {
            summary: `Tile (${site.x},${site.y}), ${site.nearestPathDist} tiles from path${elevated ? ` (elevated Z=${plan.baseZ})` : ""} (score=${Math.round(site.score)})`,
            cost: 0,
            plan,
            revision,
            replan: (g) => planFlatRideAt(g, item, catalog.pathStyle, anchor, plan.baseZ),
          }),
        );
        if (proposals.length >= MAX_PROPOSALS) break;
      }
    }

    await this.showProposals(proposals);
    return { itemName, proposals };
  }

  private async proposeTransportSites(
    grid: TileGrid,
    rideItem: InventedRideInfo,
    catalog: StaticCatalog,
    search: { existingRides: DirectorWorldView["rides"]; heatCells: DirectorWorldView["guests"]["heatCells"] },
    revision: number,
  ): Promise<SiteProposal[]> {
    const spec = await this.getCoasterSpec(rideItem.rideType, rideItem.objectIndex);
    if (!spec) return [];

    const routes = planTransportRideRoutes(grid, rideItem, spec, catalog.segmentsByType, catalog.pathStyle, search);
    const proposals: SiteProposal[] = [];

    for (const r of routes) {
      const pathCalls = r.plan.steps.filter((s) => s.call.action === "footpathplace").map((s) => s.call);
      if (pathCalls.length > 0) {
        const dry = await this.client.queryBatch(pathCalls);
        if (!dry.results.every((x) => x.ok)) continue;
      }
      proposals.push(
        makeProposal(proposals.length + 1, {
          summary: r.summary,
          cost: 0,
          plan: r.plan,
          revision,
          replan: () => r.plan,
        }),
      );
      if (proposals.length >= MAX_PROPOSALS) break;
    }

    return proposals;
  }

  private async proposeCustomCoasterStationSites(
    grid: TileGrid,
    rideItem: InventedRideInfo,
    catalog: StaticCatalog,
    revision: number,
    world: DirectorWorldView,
    syncWithRideId?: number,
  ): Promise<SiteProposal[]> {
    const spec = await this.getCoasterSpec(rideItem.rideType, rideItem.objectIndex);
    if (!spec) return [];

    let candidates: CustomCoasterStationSite[];
    let syncPartner: SyncPartnerInfo | undefined;

    if (syncWithRideId !== undefined) {
      const partnerRide = world.rides.find((r) => r.id === syncWithRideId);
      if (!partnerRide) return [];
      const { pieces } = await this.client.getRideTracks(syncWithRideId);
      const ordered = orderRideTrackPieces(pieces, catalog.segmentsByType);
      if (!ordered) return [];

      const partnerObjIdx =
        world.research.inventedRides.find((r) => r.rideType === partnerRide.type)?.objectIndex ?? rideItem.objectIndex;
      const partnerSim = await this.client.coasterSimulate({
        rideType: partnerRide.type,
        rideObject: partnerObjIdx,
        pieces: ordered.ordered,
        includeParkTerrain: true,
        excludeRideId: syncWithRideId,
      });
      const timeline = computePieceTimeline(ordered.ordered, partnerSim, catalog.segmentsByType);
      syncPartner = { rideId: syncWithRideId, name: partnerRide.name, timeline };
      candidates = planSyncedParallelStationSites(grid, rideItem, spec, ordered.origin, catalog.segmentsByType);
    } else {
      candidates = planCustomCoasterStationSites(grid, rideItem, spec, catalog.segmentsByType, {
        maxSites: MAX_PROPOSALS * 2,
      });
    }

    const proposals: SiteProposal[] = [];

    for (const stationSite of candidates) {
      const pathCalls: EngineActionCall[] = [
        ...[...stationSite.exitPath].reverse().map((p) => pathTileToActionCall(p, catalog.pathStyle)),
        ...[...stationSite.queue].reverse().map((p) => pathTileToActionCall(p, catalog.pathStyle)),
      ];
      if (pathCalls.length > 0) {
        const dry = await this.client.queryBatch(pathCalls);
        if (!dry.results.every((r) => r.ok)) continue;
      }

      const choice = proposals.length + 1;
      const tiles: TileXY[] = [
        ...stationSite.stationTiles,
        { x: stationSite.entrance.x, y: stationSite.entrance.y },
        { x: stationSite.exit.x, y: stationSite.exit.y },
      ];
      const payload: ProposalPayload = {
        kind: "custom_coaster_station",
        stationSite,
        revision,
        ...(syncPartner ? { syncPartner } : {}),
      };
      proposals.push({
        choice,
        summary: syncPartner
          ? `Parallel to "${syncPartner.name}" — ${describeStationSite(stationSite)}`
          : describeStationSite(stationSite),
        cost: 0,
        focus: { x: stationSite.origin.x, y: stationSite.origin.y, z: stationSite.origin.z },
        tiles,
        payload,
      });
      if (proposals.length >= MAX_PROPOSALS) break;
    }

    return proposals;
  }

  private async proposeCoasterSites(
    grid: TileGrid,
    td6: ParsedTd6,
    rideItem: InventedRideInfo,
    catalog: StaticCatalog,
    search: { existingRides: DirectorWorldView["rides"]; heatCells: DirectorWorldView["guests"]["heatCells"] },
    revision: number,
  ): Promise<SiteProposal[]> {
    const proposals: SiteProposal[] = [];
    const accepted: Array<{ site: TileXY; rotation: number }> = [];
    const sites = planTd6Sites(grid, td6, rideItem, catalog.segmentsByType, catalog.pathStyle, search);

    for (const { site, rotation, plan, elevated } of sites) {
      const tooClose = accepted.some(
        (a) => a.rotation === rotation && manhattan(a.site, site) < MIN_COASTER_PROPOSAL_SPACING,
      );
      if (tooClose) continue;
      // The connecting paths are the part most likely to disagree with the engine; check them now.
      const pathCalls = plan.steps.filter((s) => s.call.action === "footpathplace").map((s) => s.call);
      if (pathCalls.length > 0) {
        const dry = await this.client.queryBatch(pathCalls);
        if (!dry.results.every((r) => r.ok)) continue;
      }
      accepted.push({ site, rotation });
      const anchor = { x: site.x, y: site.y };
      proposals.push(
        makeProposal(proposals.length + 1, {
          summary: `Near (${site.x},${site.y}) rot=${rotation}, ${site.nearestPathDist} tiles from path, Z=${plan.baseZ}${elevated ? " (elevated)" : ""}`,
          cost: 0,
          plan,
          revision,
          replan: (g) =>
            planTd6At(g, td6, rideItem, catalog.segmentsByType, catalog.pathStyle, anchor, rotation),
        }),
      );
      if (proposals.length >= MAX_PROPOSALS) break;
    }
    return proposals;
  }

  private async proposePathExpansions(
    grid: TileGrid,
    pathStyle: FootpathStyleConfig,
    revision: number,
  ): Promise<SiteProposal[]> {
    const proposals: SiteProposal[] = [];
    for (const { plan, from, toward } of planPathExpansions(grid, pathStyle)) {
      const dry = await this.client.queryBatch(plan.steps.map((s) => bindStep(s, undefined)));
      if (!dry.results.every((r) => r.ok)) continue;
      const cost = dry.results.reduce((sum, r) => sum + r.cost, 0);
      const sameExtension = (other: BuildPlan): boolean =>
        other.site.x === plan.site.x &&
        other.site.y === plan.site.y &&
        other.footprint.length === plan.footprint.length &&
        other.footprint.every((t, i) => t.x === plan.footprint[i].x && t.y === plan.footprint[i].y);
      proposals.push(
        makeProposal(proposals.length + 1, {
          summary: `Extend ${plan.steps.length} path tiles from (${from.x},${from.y}) toward (${toward.x},${toward.y}) (${formatDollars(cost)})`,
          cost,
          plan,
          revision,
          replan: (g) => {
            for (const candidate of planPathExpansions(g, pathStyle)) {
              if (sameExtension(candidate.plan)) return candidate.plan;
            }
            return null;
          },
        }),
      );
      if (proposals.length >= MAX_PROPOSALS) break;
    }
    return proposals;
  }

  /** Highlights every candidate and frames the ones near the best site. */
  private async showProposals(proposals: SiteProposal[]): Promise<void> {
    if (proposals.length === 0) return;
    this.releasePlacementHold ??= this.stage.hold("placement menu", "waiting");

    const seen = new Set<string>();
    const tiles: TileXY[] = [];
    for (const p of proposals) {
      for (const t of p.tiles) {
        const key = tileKey(t.x, t.y);
        if (!seen.has(key)) {
          seen.add(key);
          tiles.push(t);
        }
      }
    }
    await this.stage.setHighlight(tiles);

    const first = proposals[0].focus;
    const radius = FRAME_RADIUS_TILES * TILE_SIZE;
    const nearby = proposals.filter(
      (p) => Math.abs(p.focus.x - first.x) + Math.abs(p.focus.y - first.y) <= radius,
    );
    await this.stage.focus({
      x: Math.round(nearby.reduce((sum, p) => sum + p.focus.x, 0) / nearby.length),
      y: Math.round(nearby.reduce((sum, p) => sum + p.focus.y, 0) / nearby.length),
      z: first.z,
    });
  }

  async previewSite(proposal: SiteProposal): Promise<void> {
    await this.stage.focus(proposal.focus);
  }

  async endPlacement(): Promise<void> {
    this.releasePlacementHold?.();
    this.releasePlacementHold = null;
    await this.stage.setHighlight([]);
  }

  async commitSite(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: CommitSiteOptions,
  ): Promise<CommitSiteFeedback> {
    const payload = proposal.payload as ProposalPayload;
    if (payload.kind === "custom_coaster_station") {
      return this.startCustomCoasterDraft(menu, proposal, payload.stationSite, opts, payload.syncPartner);
    }

    const release = this.stage.hold("build");
    try {
      await this.stage.setHighlight([]);
      await this.stage.focus(proposal.focus);

      // Another player or a human may have built here since the menu was shown.
      let plan = payload.plan;
      if (this.world.changedSince(payload.revision, planBounds(plan))) {
        const current = payload.replan(await this.world.getGrid());
        if (!current) {
          return {
            ok: false,
            message: `Could not build ${menu.itemName} at site #${proposal.choice}: the site changed and is no longer buildable.`,
          };
        }
        plan = current;
      }

      const build = async (p: BuildPlan): Promise<BuildResult> => {
        const { cash } = await this.client.getSnapshot();
        return executeBuildPlan(this.client, withRideOptions(p, opts), this.stage, {
          availableCash: cash,
          signal: opts.signal,
        });
      };

      let result = await build(plan);
      if (!result.ok && result.failure === "stale") {
        // The engine disagreed with the plan: re-read the map and try this same site once more.
        const current = payload.replan(await this.world.getGrid());
        if (current && !samePlan(current, plan)) {
          result = await build(current);
        }
      }

      if (!result.ok) {
        return {
          ok: false,
          message:
            result.failure === "cancelled"
              ? `Cancelled building ${menu.itemName}.`
              : `Could not build ${menu.itemName} at site #${proposal.choice}: ${result.error ?? "unknown error"}.`,
        };
      }

      // Its own scene, so the staff list it may show the new zones in is closed again before the view moves on.
      await this.scene("patrol zones", () => this.rebalanceStaffPatrolZones());
      await this.stage.focus(proposal.focus);
      if (plan.kind === "path") {
        return { ok: true, message: `Extended park footpath (${plan.steps.length} tiles).` };
      }
      const what =
        plan.kind === "td6_coaster"
          ? "coaster "
          : plan.kind === "transport_ride"
            ? "transport ride "
            : "";
      const themeNote = opts.colorTheme && plan.ride ? ` [${opts.colorTheme} theme]` : "";
      return {
        ok: true,
        message: `Built and opened ${what}"${result.name}" (#${result.rideId}) for ${formatDollars(result.cost)}${themeNote} (already open).`,
      };
    } finally {
      release();
    }
  }

  private async startCustomCoasterDraft(
    menu: PlacementMenu,
    proposal: SiteProposal,
    stationSite: CustomCoasterStationSite,
    opts: CommitSiteOptions,
    syncPartner?: SyncPartnerInfo,
  ): Promise<CommitSiteFeedback> {
    const release = this.stage.hold("coaster station");
    try {
      await this.stage.setHighlight([]);
      await this.stage.focus(proposal.focus);

      const [catalog, tracksRes, guests] = await Promise.all([
        this.staticCatalog(),
        this.client.getRideTracks(),
        this.client.getGuestsSummary(),
      ]);
      const started = await CoasterDraftSession.start(
        {
          client: this.client,
          getGrid: () => this.world.getGrid(),
          stage: this.stage,
          segmentsByType: catalog.segmentsByType,
          pathStyle: catalog.pathStyle,
          existingTracks: tracksRes.pieces,
          heatCells: guests.heatCells,
          syncPartner,
        },
        stationSite,
        { name: opts.name, priceTenths: opts.priceTenths, colorTheme: opts.colorTheme },
      );

      if (!started.ok) {
        return {
          ok: false,
          message: `Could not place custom coaster station for ${menu.itemName}: ${started.error}`,
        };
      }

      this.coasterDraft = started.session;
      this.releaseCoasterHold ??= this.stage.hold("coaster builder", "waiting");
      return {
        ok: true,
        message: `Placed 4-tile station for "${started.view.rideName}" (#${started.view.rideId}) and entered COASTER_BUILDER.`,
        coasterDraft: started.view,
      };
    } finally {
      release();
    }
  }

  private clearCoasterDraft(): void {
    this.coasterDraft = null;
    this.releaseCoasterHold?.();
    this.releaseCoasterHold = null;
  }

  async addCoasterElement(choice: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const release = this.stage.hold("coaster track");
    try {
      const res = await this.coasterDraft.addElement(choice);
      return { ok: res.ok, message: res.message, draft: res.view };
    } finally {
      release();
    }
  }

  async undoCoasterElements(count: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const release = this.stage.hold("coaster undo");
    try {
      const res = await this.coasterDraft.undoElements(count);
      return { ok: res.ok, message: res.message, draft: res.view };
    } finally {
      release();
    }
  }

  async tuneCoaster(opts: CoasterTuneOptions): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const release = this.stage.hold("coaster tune");
    try {
      const res = await this.coasterDraft.tune(opts);
      return { ok: res.ok, message: res.message, draft: res.view };
    } finally {
      release();
    }
  }

  async applyCoasterFix(fixId: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const release = this.stage.hold("coaster fix");
    try {
      const res = await this.coasterDraft.applyFix(fixId);
      return { ok: res.ok, message: res.message, draft: res.view };
    } finally {
      release();
    }
  }

  async finishCoaster(opts: {
    name: string;
    priceTenths?: number;
    colorTheme?: ColorTheme;
    openImmediately: boolean;
    saveTd6?: boolean;
    chaosEnabled?: boolean;
  }): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const release = this.stage.hold("coaster finish");
    try {
      const res = await this.coasterDraft.finish({
        ...opts,
        savedTracksDir: this.savedTracksDir,
      });
      if (!res.ok) {
        return { ok: false, message: res.message, draft: res.view };
      }
      this.clearCoasterDraft();
      await this.scene("patrol zones", () => this.rebalanceStaffPatrolZones());
      await this.stage.settle?.().catch(() => {});
      return { ok: true, message: res.message };
    } finally {
      release();
    }
  }

  async scrapCoaster(): Promise<ActionExecutionFeedback> {
    const draft = this.coasterDraft;
    this.clearCoasterDraft();
    if (!draft) {
      return { ok: false, message: "No active custom coaster draft." };
    }
    const res = await draft.scrap();
    return res;
  }

  /**
   * Runs management actions. A stage that can show them being done (the
   * motor, through the game's own windows) gets them; otherwise they go
   * straight to the game. The results look the same either way.
   */
  private act(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    // Outside a scene nobody would close the windows this leaves open, so it becomes one.
    if (this.sceneDepth === 0) return this.scene("management", () => this.act(calls, stopOnError));
    return this.stage.performActions
      ? this.stage.performActions(calls, stopOnError)
      : this.client.executeBatch(calls, stopOnError);
  }

  /** One management action from Neuro's point of view: the stage is held for it and tidied afterwards. */
  private async scene<T>(reason: string, body: () => Promise<T>): Promise<T> {
    const release = this.stage.hold(reason);
    this.sceneDepth += 1;
    try {
      return await body();
    } finally {
      this.sceneDepth -= 1;
      if (this.sceneDepth === 0) await this.stage.settle?.().catch(() => {});
      release();
    }
  }

  /** Scenes in progress; windows are tidied when the outermost one ends. */
  private sceneDepth = 0;

  async updateRide(opts: {
    rideId: number;
    status?: RideStatusChange;
    priceTenths?: number;
    name?: string;
  }): Promise<ActionExecutionFeedback> {
    const calls: EngineActionCall[] = [];
    if (opts.name) {
      calls.push({ action: "ridesetname", args: { ride: opts.rideId, name: opts.name } });
    }
    if (opts.priceTenths !== undefined) {
      calls.push({
        action: "ridesetprice",
        args: { ride: opts.rideId, price: opts.priceTenths, isPrimaryPrice: true },
      });
    }
    if (opts.status) {
      calls.push({
        action: "ridesetstatus",
        args: { ride: opts.rideId, status: RIDE_STATUS_CODE[opts.status] },
      });
    }
    if (calls.length === 0) {
      return { ok: false, message: "No ride changes specified." };
    }
    const res = await this.scene("ride update", () => this.act(calls, false));
    if (!res.results.some((r) => r.ok)) {
      return {
        ok: false,
        message: `Ride #${opts.rideId} update failed: ${describeEngineError(res.results)}`,
      };
    }
    return { ok: true, message: `Updated ride #${opts.rideId}.` };
  }

  async demolishRide(rideId: number): Promise<ActionExecutionFeedback> {
    const res = await this.scene("ride demolition", () =>
      this.act([{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }]),
    );
    return res.results[0]?.ok
      ? { ok: true, message: `Demolished ride #${rideId}.` }
      : { ok: false, message: `Failed to demolish ride #${rideId}: ${describeEngineError(res.results)}` };
  }

  /** Re-divides the path network between handymen and mechanics. Best-effort. */
  private async rebalanceStaffPatrolZones(): Promise<void> {
    try {
      const [grid, rides, staff] = await Promise.all([
        this.world.getGrid(),
        this.client.getRides(),
        this.client.getStaff(),
      ]);
      const assignments = computeStaffPatrolAssignments(grid, rides, staff);
      if (assignments.length === 0) return;

      const calls: EngineActionCall[] = [];
      for (const a of assignments) {
        if (a.staffType === "handyman") {
          calls.push({
            action: "staffsetorders",
            args: { id: a.staffId, staffOrders: StaffOrders.HANDYMAN_NO_MOWING },
          });
        }
        calls.push({
          action: "staffsetpatrolarea",
          args: { id: a.staffId, x1: TILE_SIZE, y1: TILE_SIZE, x2: TILE_SIZE, y2: TILE_SIZE, mode: PatrolAreaMode.CLEAR_ALL },
        });
        for (const box of a.boxes) {
          calls.push({
            action: "staffsetpatrolarea",
            args: { id: a.staffId, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, mode: PatrolAreaMode.SET },
          });
        }
      }
      await this.act(calls, false);
    } catch {
      // Patrol zones are a nicety; a failure here must not fail the action that triggered it.
    }
  }

  manageStaff(opts: { action: StaffAction; staffId?: number }): Promise<ActionExecutionFeedback> {
    return this.scene("staff", () => this.changeStaff(opts));
  }

  private async changeStaff(opts: { action: StaffAction; staffId?: number }): Promise<ActionExecutionFeedback> {
    if (opts.action === "fire") {
      if (opts.staffId === undefined) {
        return { ok: false, message: "Could not fire staff: staff_id is required." };
      }
      const res = await this.act([{ action: "stafffire", args: { id: opts.staffId } }]);
      if (res.results[0]?.ok) {
        await this.rebalanceStaffPatrolZones();
        return { ok: true, message: `Fired staff #${opts.staffId}.` };
      }
      return {
        ok: false,
        message: `Could not fire staff #${opts.staffId}: ${describeEngineError(res.results)}`,
      };
    }

    const spec = STAFF_HIRE[opts.action];
    let costumeIndex = 0;
    if (spec.type === StaffType.ENTERTAINER) {
      const dry = await this.client.queryBatch(
        ENTERTAINER_COSTUMES.map((costume) => ({
          action: "staffhire",
          args: { autoPosition: true, staffType: spec.type, costumeIndex: costume, staffOrders: spec.orders },
        })),
      );
      const available = dry.results.findIndex((r) => r.ok);
      if (available === -1) {
        return { ok: false, message: "No entertainer costumes available in this park." };
      }
      costumeIndex = ENTERTAINER_COSTUMES[available];
    }

    const res = await this.act([
      {
        action: "staffhire",
        args: { autoPosition: true, staffType: spec.type, costumeIndex, staffOrders: spec.orders },
      },
    ]);
    if (!res.results[0]?.ok) {
      return { ok: false, message: `Could not hire ${spec.label}: ${describeEngineError(res.results)}` };
    }
    if (opts.action === "hire_handyman" || opts.action === "hire_mechanic") {
      await this.rebalanceStaffPatrolZones();
      return { ok: true, message: `Hired a new ${spec.label} and assigned park patrol zones.` };
    }
    return { ok: true, message: `Hired a new ${spec.label}.` };
  }

  async manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: keyof typeof ResearchCategoryBit;
    adCampaign?: keyof typeof AdCampaignType;
  }): Promise<ActionExecutionFeedback> {
    const calls: EngineActionCall[] = [];

    if (opts.loanDeltaTenths !== undefined) {
      const snap = await this.client.getSnapshot();
      const target = Math.max(0, Math.min(snap.maxBankLoan, snap.bankLoan + opts.loanDeltaTenths));
      calls.push({ action: "parksetloan", args: { value: target } });
    }
    if (opts.parkEntryFeeTenths !== undefined) {
      calls.push({ action: "parksetentrancefee", args: { value: Math.max(0, opts.parkEntryFeeTenths) } });
    }
    if (opts.researchFocus) {
      calls.push({
        action: "parksetresearchfunding",
        args: { priorities: ResearchCategoryBit[opts.researchFocus], fundingAmount: RESEARCH_FUNDING_NORMAL },
      });
    }
    if (opts.adCampaign) {
      calls.push({
        action: "parkmarketing",
        args: { type: AdCampaignType[opts.adCampaign], item: 0, duration: AD_CAMPAIGN_WEEKS },
      });
    }

    if (calls.length === 0) {
      return { ok: false, message: "No financial changes provided." };
    }
    const res = await this.scene("finances", () => this.act(calls, false));
    return res.results.some((r) => r.ok)
      ? { ok: true, message: "Updated park finances/campaigns." }
      : { ok: false, message: `Finance update failed: ${describeEngineError(res.results)}` };
  }

  /** Dry-runs `calls`, filters to affordable successes within `maxSpend`, and executes them. */
  private async executeBudgetedCalls(
    calls: EngineActionCall[],
    maxSpend: number,
    groupSize = 1,
  ): Promise<{ executed: number; totalCost: number; error?: string }> {
    if (calls.length === 0) return { executed: 0, totalCost: 0 };
    const dry = await this.client.queryBatch(calls);
    const chosen: EngineActionCall[] = [];
    let running = 0;

    for (let i = 0; i + groupSize - 1 < calls.length; i += groupSize) {
      let groupOk = true;
      let groupCost = 0;
      for (let g = 0; g < groupSize; g++) {
        const r = dry.results[i + g];
        if (!r?.ok) {
          groupOk = false;
          break;
        }
        groupCost += r.cost;
      }
      if (!groupOk) continue;
      if (chosen.length > 0 && running + groupCost > maxSpend) break;
      if (chosen.length === 0 && groupCost > maxSpend) {
        return { executed: 0, totalCost: 0, error: `Budget cap (${formatDollars(maxSpend)}) too low (needs ${formatDollars(groupCost)}).` };
      }
      for (let g = 0; g < groupSize; g++) {
        chosen.push(calls[i + g]!);
      }
      running += groupCost;
    }

    if (chosen.length === 0) {
      return { executed: 0, totalCost: 0, error: describeEngineError(dry.results) };
    }

    const exec = await this.client.executeBatch(chosen, false);
    let executed = 0;
    let totalCost = 0;
    for (const r of exec.results) {
      if (r.ok) {
        executed++;
        totalCost += r.cost;
      }
    }
    return {
      executed,
      totalCost,
      ...(executed === 0 ? { error: describeEngineError(exec.results) } : {}),
    };
  }

  async furnishArea(opts: {
    targetType: FurnishTargetType;
    targetId?: number;
    item: FurnishItemKind;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    const release = this.stage.hold("furnish area");
    try {
      const [catalog, grid, snap] = await Promise.all([
        this.staticCatalog(),
        this.world.getGrid(),
        this.client.getSnapshot(),
      ]);
      const plan = planFurnishArea(grid, catalog.footpathAdditions, opts.world, opts);
      if (plan.calls.length === 0) {
        return { ok: false, message: plan.missingReason ?? `Nothing to furnish in ${plan.targetLabel}.` };
      }

      const maxSpend = Math.min(snap.cash, opts.budgetCapTenths ?? snap.cash);
      const groupSize = opts.item === "repair_vandalism" ? 2 : 1;
      await this.stage.focus(plan.focus);
      await this.stage.setHighlight(plan.tiles.slice(0, 24));
      const res = await this.executeBudgetedCalls(plan.calls, maxSpend, groupSize);
      await this.stage.setHighlight([]);
      if (res.executed === 0) {
        return { ok: false, message: `Could not furnish ${plan.targetLabel}: ${res.error ?? "failed"}.` };
      }
      const itemsDone = groupSize === 2 ? Math.floor(res.executed / 2) : res.executed;
      return {
        ok: true,
        message: `Furnished ${itemsDone} tile(s) (${opts.item}) in ${plan.targetLabel} for ${formatDollars(res.totalCost)}.`,
      };
    } finally {
      release();
    }
  }

  async decorateArea(opts: {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    const release = this.stage.hold("decorate area");
    try {
      const [catalog, grid, snap] = await Promise.all([
        this.staticCatalog(),
        this.world.getGrid(),
        this.client.getSnapshot(),
      ]);
      const plan = planDecorateArea(grid, catalog.smallScenery, catalog.sceneryGroups, opts.world, opts);
      if (plan.calls.length === 0) {
        return {
          ok: false,
          message: `${plan.missingReason ?? `Could not decorate ${plan.targetLabel}.`} Available styles: ${plan.availableStyles.join(", ")}.`,
        };
      }

      const rideBefore =
        opts.targetType === "ride" && opts.targetId !== undefined
          ? (await this.client.getRides()).find((r) => r.id === opts.targetId)
          : undefined;
      const maxSpend = Math.min(snap.cash, opts.budgetCapTenths ?? snap.cash);
      await this.stage.focus(plan.focus);
      await this.stage.setHighlight(plan.tiles.slice(0, 24));
      const res = await this.executeBudgetedCalls(plan.calls, maxSpend, 1);
      await this.stage.setHighlight([]);
      if (res.executed === 0) {
        return { ok: false, message: `Could not decorate ${plan.targetLabel}: ${res.error ?? "failed"}.` };
      }

      let ratingNote = "";
      if (rideBefore && rideBefore.excitement >= 0) {
        const rideAfter = (await this.client.getRides()).find((r) => r.id === opts.targetId);
        if (rideAfter && rideAfter.excitement !== rideBefore.excitement && rideAfter.excitement >= 0) {
          ratingNote = ` (Excitement ${(rideBefore.excitement / 100).toFixed(2)} -> ${(rideAfter.excitement / 100).toFixed(2)})`;
        }
      }
      return {
        ok: true,
        message: `Decorated ${plan.targetLabel} (${plan.styleUsed}, ${res.executed} items) for ${formatDollars(res.totalCost)}${ratingNote}.`,
      };
    } finally {
      release();
    }
  }

  async terraformZone(opts: {
    zoneId: number;
    operation: TerraformOperation;
    groundStyle?: GroundStyle;
    budgetCapTenths?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    const release = this.stage.hold("terraform zone");
    try {
      const [catalog, grid, snap] = await Promise.all([
        this.staticCatalog(),
        this.world.getGrid(),
        this.client.getSnapshot(),
      ]);
      const plan = planTerraformZone(grid, catalog.terrainSurfaces, opts.world, opts);
      if (plan.calls.length === 0) {
        return { ok: false, message: plan.missingReason ?? `Nothing to terraform in ${plan.zoneLabel}.` };
      }

      const maxSpend = Math.min(snap.cash, opts.budgetCapTenths ?? snap.cash);
      await this.stage.focus(plan.focus);
      await this.stage.setHighlight(plan.tiles.slice(0, 24));
      const res = await this.executeBudgetedCalls(plan.calls, maxSpend, 1);
      let totalCost = res.totalCost;
      let totalExec = res.executed;

      if (totalExec > 0 && plan.followUpCalls.length > 0) {
        const remaining = Math.max(0, maxSpend - totalCost);
        const follow = await this.executeBudgetedCalls(plan.followUpCalls, remaining, 1);
        totalCost += follow.totalCost;
        totalExec += follow.executed;
      }

      await this.stage.setHighlight([]);
      if (totalExec === 0) {
        return {
          ok: false,
          message: `Terraform ${opts.operation} in ${plan.zoneLabel} failed: ${res.error ?? "rejected"}.`,
        };
      }
      return {
        ok: true,
        message: `${plan.description} (${totalExec} op(s), ${formatDollars(totalCost)}).`,
      };
    } finally {
      release();
    }
  }

  async focusCamera(opts: {
    targetType: CameraTargetType;
    targetId?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    const { target, label } = this.resolveCameraTarget(opts.targetType, opts.targetId, opts.world);
    await this.stage.focus(target);
    return { ok: true, message: `Focused camera on ${label}.` };
  }

  private resolveCameraTarget(
    targetType: CameraTargetType,
    targetId: number | undefined,
    world: DirectorWorldView,
  ): { target: CameraFocusParams; label: string } {
    const grid = this.world.peekGrid();
    const stationOf = (ride: DirectorWorldView["rides"][number] | undefined) => {
      const st = ride?.stations[0];
      return ride && st ? { target: { x: st.x, y: st.y, z: st.z }, label: `ride "${ride.name}"` } : null;
    };

    if (targetType === "ride") {
      const hit = stationOf(world.rides.find((r) => r.id === targetId) ?? world.rides[0]);
      if (hit) return hit;
    } else if (targetType === "guest") {
      const active = grid?.getActiveParkBounds();
      const inPark = world.guests.sampleGuests.filter((g) => {
        if (g.x < 0 || g.y < 0) return false;
        const tx = worldToTile(g.x);
        const ty = worldToTile(g.y);
        if (grid && !grid.isOwned(tx, ty)) return false;
        return !active || (tx >= active.minX && tx <= active.maxX && ty >= active.minY && ty <= active.maxY);
      });
      const guest = inPark.find((g) => g.id === targetId) ?? inPark[0];
      if (guest) {
        return { target: { x: guest.x, y: guest.y, z: guest.z }, label: `guest "${guest.name}"` };
      }
      const hit = stationOf(world.rides.find((r) => r.status === "open" && r.stations[0]));
      if (hit) return hit;
    } else if (targetType === "entrance") {
      const ent = grid?.getParkEntranceTile();
      if (ent) {
        return {
          target: { x: tileToWorld(ent.x), y: tileToWorld(ent.y), z: ent.surfaceZ },
          label: "park entrance",
        };
      }
    }

    const zones = world.analysis.zones;
    const zone = (targetType === "zone" ? zones.find((z) => z.id === targetId) : undefined) ?? zones[0];
    if (zone) {
      return {
        target: { x: tileToWorld(zone.centerX), y: tileToWorld(zone.centerY) },
        label: `zone ${zone.name}`,
      };
    }
    const bounds = grid?.getActiveParkBounds() ?? grid?.getOwnedBounds();
    return {
      target: bounds
        ? {
            x: Math.floor(tileToWorld(bounds.minX + bounds.maxX) / 2),
            y: Math.floor(tileToWorld(bounds.minY + bounds.maxY) / 2),
          }
        : {
            x: Math.floor(tileToWorld(world.snapshot.mapSize.x) / 2),
            y: Math.floor(tileToWorld(world.snapshot.mapSize.y) / 2),
          },
      label: "park center",
    };
  }

  async guestAction(opts: {
    guestId: number;
    action: GuestActionKind;
    name?: string;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    if (opts.action === "rename") {
      const res = await this.scene("guest rename", () =>
        this.act([{ action: "guestsetname", args: { peep: opts.guestId, name: opts.name ?? "VIP" } }]),
      );
      return res.results[0]?.ok
        ? { ok: true, message: `Renamed guest #${opts.guestId} to "${opts.name}".` }
        : {
            ok: false,
            message: `Failed to rename guest #${opts.guestId}: ${describeEngineError(res.results)}`,
          };
    }

    const guest = opts.world.guests.sampleGuests.find((g) => g.id === opts.guestId);
    if (!guest) {
      return { ok: false, message: `Guest #${opts.guestId} not found in recent sample.` };
    }
    const water = findWaterTile(await this.world.getGrid());
    if (!water) {
      return { ok: false, message: "No water tiles found in this park." };
    }
    const res = await this.client.executeBatch([
      {
        action: "peeppickup",
        args: { type: PeepPickupType.PICKUP, id: guest.id, x: guest.x, y: 0, z: 0, playerId: 0 },
      },
      {
        action: "peeppickup",
        args: { type: PeepPickupType.PLACE, id: guest.id, x: water.x, y: water.y, z: water.z, playerId: 0 },
      },
    ]);
    return res.completedCount === 2
      ? { ok: true, message: `Dropped "${guest.name}" into the water!` }
      : { ok: false, message: `Guest drop failed: ${describeEngineError(res.results)}` };
  }

  async resolveCrisis(
    crisis: CrisisEvent,
    choice: number,
    world: DirectorWorldView,
  ): Promise<ActionExecutionFeedback> {
    if (crisis.kind === "rain" && choice === 1) {
      const kiosks = world.rides.filter((r) => r.type === RideType.INFORMATION_KIOSK);
      if (kiosks.length === 0) {
        return { ok: true, message: "No Information Kiosks built to adjust umbrella prices." };
      }
      const res = await this.scene("umbrella prices", () =>
        this.act(
          kiosks.map((k) => ({
            action: "ridesetprice",
            args: { ride: k.id, price: RAIN_UMBRELLA_PRICE, isPrimaryPrice: false },
          })),
          false,
        ),
      );
      return res.completedCount > 0
        ? {
            ok: true,
            message: `Raised umbrella prices to ${formatDollars(RAIN_UMBRELLA_PRICE)} at ${res.completedCount} kiosk(s).`,
          }
        : { ok: false, message: "Failed to raise umbrella prices." };
    }
    if (crisis.kind === "ride_breakdown") {
      if (choice === 1) {
        return this.manageStaff({ action: "hire_mechanic" });
      }
      if (choice === 2 && crisis.rideId !== undefined) {
        return this.updateRide({ rideId: crisis.rideId, status: "close" });
      }
    }
    if (crisis.kind === "low_rating" && choice === 1) {
      return this.manageStaff({ action: "hire_handyman" });
    }
    if (crisis.kind === "low_cash" && choice === 1) {
      return this.manageFinances({ loanDeltaTenths: LOW_CASH_LOAN });
    }
    return { ok: true, message: `Event #${crisis.eventId} acknowledged.` };
  }

  async setGameSpeed(speed: GameSpeed): Promise<ActionExecutionFeedback> {
    const res = await this.client.executeBatch([{ action: "gamesetspeed", args: { speed } }]);
    return res.results[0]?.ok
      ? { ok: true, message: `Game speed set to ${speed}.` }
      : { ok: false, message: `Failed to set game speed: ${describeEngineError(res.results)}` };
  }

  async setPaused(paused: boolean): Promise<ActionExecutionFeedback> {
    const snap = await this.client.getSnapshot();
    if (snap.paused === paused) {
      return { ok: true, message: `Game already ${paused ? "paused" : "running"}.` };
    }
    const res = await this.client.executeBatch([{ action: "pausetoggle", args: {} }]);
    return res.results[0]?.ok
      ? { ok: true, message: paused ? "Game paused." : "Game unpaused." }
      : { ok: false, message: `Failed to toggle pause: ${describeEngineError(res.results)}` };
  }

  async setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    const res = await this.client.executeBatch([
      {
        action: "parksetparameter",
        args: { parameter: open ? ParkParameter.OPEN : ParkParameter.CLOSE, value: 0 },
      },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: open ? "Park opened." : "Park closed." }
      : {
          ok: false,
          message: `Failed to ${open ? "open" : "close"} park: ${describeEngineError(res.results)}`,
        };
  }

  async updateHud(params: HudStateParams): Promise<void> {
    await this.client.updateHud(params);
  }
}

function makeProposal(
  choice: number,
  p: { summary: string; cost: number; plan: BuildPlan; revision: number; replan: (grid: TileGrid) => BuildPlan | null },
): SiteProposal {
  const payload: ProposalPayload = { kind: "build_plan", plan: p.plan, revision: p.revision, replan: p.replan };
  return {
    choice,
    summary: p.summary,
    cost: p.cost,
    focus: { x: tileToWorld(p.plan.site.x), y: tileToWorld(p.plan.site.y), z: p.plan.baseZ },
    tiles: p.plan.footprint,
    payload,
  };
}

function samePlan(a: BuildPlan, b: BuildPlan): boolean {
  return JSON.stringify(a.steps) === JSON.stringify(b.steps);
}

/** Centre of the first water tile, in world coordinates. */
function findWaterTile(grid: TileGrid): { x: number; y: number; z: number } | null {
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (t && t.waterHeight > t.surfaceZ) {
        return { x: tileToWorld(x) + TILE_SIZE / 2, y: tileToWorld(y) + TILE_SIZE / 2, z: t.waterHeight };
      }
    }
  }
  return null;
}
