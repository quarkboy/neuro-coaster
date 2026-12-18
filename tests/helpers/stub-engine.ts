import { RideType } from "@neuro-coaster/protocol";
import type { GameSpeed, HudStateParams } from "@neuro-coaster/protocol";
import type { CoasterTuneOptions } from "../../packages/orchestrator/src/coaster/operating-modes.ts";
import type { CoasterBuilderView } from "../../packages/orchestrator/src/coaster/session.ts";
import type { ColorTheme } from "../../packages/orchestrator/src/solver/color-themes.ts";
import type { DecorateDensity, DecorateTargetType } from "../../packages/orchestrator/src/solver/scenery.ts";
import type { TerraformOperation } from "../../packages/orchestrator/src/solver/terraform.ts";
import type { FurnishItemKind, FurnishTargetType } from "../../packages/orchestrator/src/solver/upkeep.ts";
import type {
  ActionExecutionFeedback,
  CoasterDraftFeedback,
  CommitSiteFeedback,
  CommitSiteOptions,
  CrisisEvent,
  DirectorEngine,
  PathAction,
  PlacementMenu,
  SiteProposal,
} from "../../packages/orchestrator/src/director/engine.ts";
import type { PathSurvey } from "../../packages/orchestrator/src/director/live/paths.ts";
import type { ServiceRequest } from "../../packages/orchestrator/src/director/live/service.ts";
import type { BuildMenuOption } from "../../packages/orchestrator/src/director/presenter.ts";
import type { DirectorWorldView } from "../../packages/orchestrator/src/world/world-view.ts";
import type { BuildCategory } from "../../packages/orchestrator/src/director/schemas.ts";

export function makeRainWorld() {
  const world = makeStubWorld("rain");
  world.rides.push({ ...world.rides[0], id: 2, type: RideType.INFORMATION_KIOSK,
    name: "Information Kiosk", classification: "facility", price: [10, 30] });
  return world;
}

export function makeStubWorld(weather = "sunny"): DirectorWorldView {
  return {
    snapshot: {
      gameSpeed: 1,
      paused: false,
      date: { year: 1, month: 0, day: 1, ticksElapsed: 100, monthTicks: 400 },
      parkName: "Mock Park",
      parkOpen: true,
      cash: 100000,
      bankLoan: 100000,
      maxBankLoan: 200000,
      parkValue: 50000,
      companyValue: 50000,
      rating: 700,
      guests: 25,
      entranceFee: 100,
      mapSize: { x: 64, y: 64 },
      scenario: {
        name: "Mock Scenario",
        filename: "Mock.SC6",
        status: "inProgress",
        objectiveType: "guestsBy",
        objectiveGuests: 400,
        objectiveParkValue: 0,
        objectiveYear: 3,
      },
      weather: { current: weather, temperature: 21 },
    },
    rides: [
      {
        id: 1,
        name: "Merry-Go-Round 1",
        type: 33,
        classification: "ride",
        status: "open",
        price: [15],
        excitement: 150,
        intensity: 80,
        nausea: 50,
        runningCost: 20,
        totalProfit: 100,
        totalCustomers: 30,
        downtime: 0,
        stations: [{ x: 320, y: 320, z: 112, hasEntrance: true, hasExit: true }],
      },
    ],
    guests: {
      totalInPark: 25,
      lostCount: 0,
      hungryCount: 1,
      thirstyCount: 1,
      toiletCount: 0,
      tiredCount: 0,
      nauseousCount: 0,
      topThoughts: [],
      heatCells: [{ cellX: 1, cellY: 1, count: 25 }],
      sampleGuests: [{ id: 10, name: "Guest 10", x: 320, y: 320, z: 112, isLost: false }],
    },
    staff: [],
    research: {
      funding: 2,
      priorities: ["rollercoaster"],
      inventedRides: [
        {
          category: "gentle",
          rideType: 33,
          objectIndex: 0,
          identifier: "rct2.ride.mgr1",
          legacyIdentifier: "MGR1",
          name: "Merry-Go-Round",
        },
      ],
    },
    analysis: {
      cashHeadroom: 200000,
      zones: [{ id: 1, name: "Central Park", centerX: 32, centerY: 32, rideIds: [1], buildableTiles: 50, trafficScore: 10 }],
      bottlenecks: [],
    },
  };
}

export function stubProposal(choice: number, summary: string, tileX: number, tileY: number): SiteProposal {
  return {
    choice,
    summary,
    cost: 5000,
    focus: { x: tileX * 32, y: tileY * 32 },
    tiles: [{ x: tileX, y: tileY }],
    payload: {},
  };
}

export function makeStubCoasterDraft(overrides: Partial<CoasterBuilderView> = {}): CoasterBuilderView {
  return {
    stepId: 1,
    rideId: 42,
    rideName: "Stub Coaster",
    rideTypeName: "Wooden Roller Coaster",
    sectionCount: 0,
    pieceCount: 4,
    isClosed: false,
    canCloseNow: false,
    head: { x: 640, y: 640, z: 112, direction: 2 },
    headSpeedMph: 8,
    headHeightFt: 0,
    distanceToStationTiles: 4,
    liftSpeedMph: 5,
    numTrains: 1,
    numCarsPerTrain: 4,
    mode: "continuous_circuit",
    sim: {
      completedCircuit: false,
      reachedEnd: true,
      stalled: false,
      crashed: false,
      stationOverspeed: false,
      maxSpeedMph: 8,
      maxPositiveG: 1.0,
      minVerticalG: 1.0,
      maxLateralG: 0.0,
      rideLengthMeters: 24,
      drops: 0,
      inversions: 0,
    },
    diagnostics: [],
    fixes: [],
    options: [
      {
        choice: 1,
        kind: "macro",
        macroId: "lift_medium",
        label: "Medium chain lift (+36ft)",
        category: "lift",
        preview: "exit 5 mph, +36ft, 6 pcs",
      },
      {
        choice: 2,
        kind: "close_circuit",
        label: "Close circuit back to station (+12 pcs, w/ brakes)",
        category: "close",
        preview: "E=5.40 I=6.10 N=2.80",
      },
    ],
    ...overrides,
  };
}

/**
 * The one in-memory `DirectorEngine` used by offline tests. It records what
 * the director asked for; tests override a method or a field to shape a scenario.
 */
export class StubDirectorEngine implements DirectorEngine {
  world = makeStubWorld();
  proposals: SiteProposal[] = [
    stubProposal(1, "Near entrance ($500)", 10, 10),
    stubProposal(2, "East lake ($600)", 20, 20),
  ];

  commits: Array<{ item: string; choice: number; name?: string; priceTenths?: number; colorTheme?: ColorTheme }> = [];
  coasterEvents: string[] = [];
  coasterDraft: CoasterBuilderView | null = null;
  previews: number[] = [];
  placementsEnded = 0;
  staffActions: string[] = [];
  staffCalls: Array<{ action: string; staffId?: number; zoneId?: number }> = [];
  financeCalls: Array<{
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: string;
    adCampaign?: string;
    campaignWeeks?: number;
    rideId?: number;
  }> = [];
  guestActions: Array<{ guestId: number; action: string; name?: string; zoneId?: number }> = [];
  cameraFocuses: Array<{ targetType: string; targetId?: number }> = [];
  crisisResolutions: Array<{ kind: string; choice: number }> = [];
  hudUpdates: HudStateParams[] = [];
  /** A park with no paths worth reporting. */
  paths = { active: 0, physical: 0, junctions: 0, deadEnds: 0, core: 0, detours: [], signed: [],
    links: [], repairs: [], closures: [] } as unknown as PathSurvey;

  async refreshWorld(): Promise<DirectorWorldView> {
    return this.world;
  }
  async listBuildCatalog(category: BuildCategory, _world: DirectorWorldView): Promise<BuildMenuOption[]> {
    if (category === "custom_coaster") {
      return [{ number: 1, label: "Wooden Roller Coaster (max 68ft)" }];
    }
    if (category === "transport_ride") {
      return [{ number: 1, label: "Monorail (2-station transport loop)" }];
    }
    if (category === "facilities") {
      return [
        {
          number: 1,
          label: "Restroom",
          rideItem: {
            category: "shop",
            rideType: 36,
            objectIndex: 1,
            identifier: "rct2.ride.toil1",
            legacyIdentifier: "TOIL1",
            name: "Restroom",
          },
        },
      ];
    }
    return [{ number: 1, label: "Merry-Go-Round", rideItem: this.world.research.inventedRides[0] }];
  }
  async proposeSites(
    _category: BuildCategory,
    option: BuildMenuOption | null,
    _world: DirectorWorldView,
    _opts?: { syncWithRideId?: number },
  ): Promise<{ itemName: string; proposals: SiteProposal[] }> {
    return { itemName: option?.label ?? "Path Expansion", proposals: this.proposals };
  }
  async previewSite(proposal: SiteProposal): Promise<void> {
    this.previews.push(proposal.choice);
  }
  async endPlacement(): Promise<void> {
    this.placementsEnded++;
  }
  async commitSite(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: CommitSiteOptions,
  ): Promise<CommitSiteFeedback> {
    this.commits.push({
      item: menu.itemName,
      choice: proposal.choice,
      name: opts.name,
      priceTenths: opts.priceTenths,
      ...(opts.colorTheme ? { colorTheme: opts.colorTheme } : {}),
    });
    if (menu.category === "custom_coaster") {
      this.coasterDraft = makeStubCoasterDraft({
        rideName: opts.name ?? "Custom Coaster",
      });
      return {
        ok: true,
        message: `Placed 4-tile station for "${this.coasterDraft.rideName}" and entered COASTER_BUILDER.`,
        coasterDraft: this.coasterDraft,
      };
    }
    return { ok: true, message: `Built "${opts.name ?? menu.itemName}" at site #${proposal.choice}.` };
  }
  async addCoasterElement(choice: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) return { ok: false, message: "No active coaster draft." };
    this.coasterEvents.push(`add:${choice}`);
    const opt = this.coasterDraft.options.find((o) => o.choice === choice);
    const closed = opt?.kind === "close_circuit";
    this.coasterDraft = {
      ...this.coasterDraft,
      stepId: this.coasterDraft.stepId + 1,
      sectionCount: this.coasterDraft.sectionCount + 1,
      pieceCount: this.coasterDraft.pieceCount + 6,
      isClosed: closed,
      sim: {
        ...this.coasterDraft.sim,
        completedCircuit: closed,
        ratings: closed ? { excitement: 540, intensity: 610, nausea: 280 } : undefined,
      },
      fixes: closed
        ? []
        : [{ fixId: 1, kind: "boost_lift_speed", sectionIndex: 0, summary: "Increase lift speed" }],
      options: closed ? [] : this.coasterDraft.options,
    };
    return { ok: true, message: `Added ${opt?.label ?? choice}.`, draft: this.coasterDraft };
  }
  async undoCoasterElements(count: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) return { ok: false, message: "No active coaster draft." };
    this.coasterEvents.push(`undo:${count}`);
    this.coasterDraft = {
      ...this.coasterDraft,
      stepId: this.coasterDraft.stepId + 1,
      sectionCount: Math.max(0, this.coasterDraft.sectionCount - count),
      isClosed: false,
      options: makeStubCoasterDraft().options,
    };
    return { ok: true, message: `Undid ${count} section(s).`, draft: this.coasterDraft };
  }
  async tuneCoaster(opts: CoasterTuneOptions): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) return { ok: false, message: "No active coaster draft." };
    this.coasterEvents.push(`tune:${JSON.stringify(opts)}`);
    this.coasterDraft = {
      ...this.coasterDraft,
      stepId: this.coasterDraft.stepId + 1,
      liftSpeedMph: opts.liftSpeedMph ?? this.coasterDraft.liftSpeedMph,
      numTrains: opts.trains ?? this.coasterDraft.numTrains,
      numCarsPerTrain: opts.carsPerTrain ?? this.coasterDraft.numCarsPerTrain,
    };
    return { ok: true, message: "Tuned coaster settings.", draft: this.coasterDraft };
  }
  async applyCoasterFix(fixId: number): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) return { ok: false, message: "No active coaster draft." };
    this.coasterEvents.push(`fix:${fixId}`);
    this.coasterDraft = {
      ...this.coasterDraft,
      stepId: this.coasterDraft.stepId + 1,
      fixes: [],
      diagnostics: [],
    };
    return { ok: true, message: `Applied fix #${fixId}.`, draft: this.coasterDraft };
  }
  async finishCoaster(opts: {
    name: string;
    priceTenths?: number;
    colorTheme?: ColorTheme;
    openImmediately: boolean;
    saveTd6?: boolean;
  }): Promise<CoasterDraftFeedback> {
    if (!this.coasterDraft) return { ok: false, message: "No active coaster draft." };
    this.coasterEvents.push(
      `finish:${opts.name}:${opts.openImmediately}:${Boolean(opts.saveTd6)}${opts.colorTheme ? `:${opts.colorTheme}` : ""}`,
    );
    this.coasterDraft = null;
    return {
      ok: true,
      message: `Finished & ${opts.openImmediately ? "opened" : "placed in test mode"} custom coaster "${opts.name}" (#42) [E=5.40 I=6.10 N=2.80].`,
    };
  }
  async scrapCoaster(): Promise<ActionExecutionFeedback> {
    this.coasterEvents.push("scrap");
    this.coasterDraft = null;
    return { ok: true, message: "Scrapped custom coaster draft." };
  }
  async updateRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Updated ride." };
  }
  async demolishRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Demolished ride." };
  }
  async manageStaff(opts: { action: string; staffId?: number; zoneId?: number }): Promise<ActionExecutionFeedback> {
    this.staffActions.push(opts.action);
    this.staffCalls.push({ action: opts.action, staffId: opts.staffId, zoneId: opts.zoneId });
    return {
      ok: true,
      message: opts.zoneId !== undefined ? `Staff updated in zone #${opts.zoneId}.` : "Staff updated.",
    };
  }
  async manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: string;
    adCampaign?: string;
    campaignWeeks?: number;
    rideId?: number;
  }): Promise<ActionExecutionFeedback> {
    this.financeCalls.push(opts);
    return { ok: true, message: "Finances updated." };
  }
  async furnishArea(opts: {
    targetType: FurnishTargetType;
    targetId?: number;
    item: FurnishItemKind;
  }): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Furnished ${opts.targetType} with ${opts.item}.` };
  }
  async decorateArea(opts: {
    targetType: DecorateTargetType;
    targetId?: number;
    style: string;
    density: DecorateDensity;
  }): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Decorated ${opts.targetType} (${opts.style}, ${opts.density}).` };
  }
  async terraformZone(opts: {
    zoneId: number;
    operation: TerraformOperation;
  }): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Terraformed zone #${opts.zoneId} (${opts.operation}).` };
  }
  async focusCamera(opts: { targetType: string; targetId?: number }): Promise<ActionExecutionFeedback> {
    this.cameraFocuses.push({ targetType: opts.targetType, targetId: opts.targetId });
    return { ok: true, message: "Camera focused." };
  }
  async guestAction(opts: {
    guestId: number;
    action: string;
    name?: string;
    zoneId?: number;
  }): Promise<ActionExecutionFeedback> {
    this.guestActions.push({ guestId: opts.guestId, action: opts.action, name: opts.name, zoneId: opts.zoneId });
    return { ok: true, message: "Guest action applied." };
  }
  async resolveCrisis(crisis: CrisisEvent, choice: number): Promise<ActionExecutionFeedback> {
    this.crisisResolutions.push({ kind: crisis.kind, choice });
    return { ok: true, message: `Resolved ${crisis.kind} with option ${choice}.` };
  }
  async setGameSpeed(speed: GameSpeed): Promise<ActionExecutionFeedback> {
    this.world.snapshot.gameSpeed = speed;
    return { ok: true, message: `Speed ${speed}` };
  }
  async setPaused(paused: boolean): Promise<ActionExecutionFeedback & { changed: boolean }> {
    const changed = this.world.snapshot.paused !== paused;
    this.world.snapshot.paused = paused;
    return { ok: true, changed, message: paused ? "Paused" : "Unpaused" };
  }
  async setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.parkOpen = open;
    return { ok: true, message: open ? "Park opened." : "Park closed." };
  }
  async updateHud(params: HudStateParams): Promise<void> {
    this.hudUpdates.push(params);
  }
  async editRideDraft(): Promise<CommitSiteFeedback> {
    return { ok: false, message: "The stub has no ride drafts." };
  }
  async serviceRide(request: ServiceRequest): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Serviced ride #${request.ride_id} (${request.action}).` };
  }
  async manageLand(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Land surveyed." };
  }
  async listPaths(): Promise<PathSurvey> {
    return this.paths;
  }
  repairPrompt(): string | undefined {
    return undefined;
  }
  async managePaths(action: PathAction, id: string): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Paths: ${action} ${id}.` };
  }
  async listScenery(): Promise<string[]> {
    return [];
  }
}
