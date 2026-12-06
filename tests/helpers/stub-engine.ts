import type { GameSpeed, HudStateParams } from "@neuro-coaster/protocol";
import type {
  ActionExecutionFeedback,
  CommitSiteOptions,
  CrisisEvent,
  DirectorEngine,
  PlacementMenu,
  SiteProposal,
} from "../../packages/orchestrator/src/director/engine.ts";
import type { BuildMenuOption, DirectorWorldView } from "../../packages/orchestrator/src/director/presenter.ts";
import type { BuildCategory } from "../../packages/orchestrator/src/director/schemas.ts";

export function makeStubWorld(weather = "sunny"): DirectorWorldView {
  return {
    snapshot: {
      hasUi: false,
      gameMode: "normal",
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
      weather: { climate: "warm", current: weather, temperature: 21, future: "sunny" },
      rideCount: 1,
      pluginTicks: 100,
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

  commits: Array<{ item: string; choice: number; name?: string; priceTenths?: number }> = [];
  previews: number[] = [];
  placementsEnded = 0;
  staffActions: string[] = [];
  cameraFocuses: Array<{ targetType: string; targetId?: number }> = [];
  crisisResolutions: Array<{ kind: string; choice: number }> = [];
  hudUpdates: HudStateParams[] = [];

  async refreshWorld(): Promise<DirectorWorldView> {
    return this.world;
  }
  async listBuildCatalog(_category: BuildCategory, _world: DirectorWorldView): Promise<BuildMenuOption[]> {
    return [{ number: 1, label: "Merry-Go-Round", rideItem: this.world.research.inventedRides[0] }];
  }
  async proposeSites(
    _category: BuildCategory,
    option: BuildMenuOption | null,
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
  ): Promise<ActionExecutionFeedback> {
    this.commits.push({
      item: menu.itemName,
      choice: proposal.choice,
      name: opts.name,
      priceTenths: opts.priceTenths,
    });
    return { ok: true, message: `Built "${opts.name ?? menu.itemName}" at site #${proposal.choice}.` };
  }
  async updateRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Updated ride." };
  }
  async demolishRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Demolished ride." };
  }
  async manageStaff(opts: { action: string }): Promise<ActionExecutionFeedback> {
    this.staffActions.push(opts.action);
    return { ok: true, message: "Staff updated." };
  }
  async manageFinances(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Finances updated." };
  }
  async focusCamera(opts: { targetType: string; targetId?: number }): Promise<ActionExecutionFeedback> {
    this.cameraFocuses.push({ targetType: opts.targetType, targetId: opts.targetId });
    return { ok: true, message: "Camera focused." };
  }
  async guestAction(): Promise<ActionExecutionFeedback> {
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
  async setPaused(paused: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.paused = paused;
    return { ok: true, message: paused ? "Paused" : "Unpaused" };
  }
  async setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.parkOpen = open;
    return { ok: true, message: open ? "Park opened." : "Park closed." };
  }
  async updateHud(params: HudStateParams): Promise<void> {
    this.hudUpdates.push(params);
  }
}
