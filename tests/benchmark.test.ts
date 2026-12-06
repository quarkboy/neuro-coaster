import assert from "node:assert/strict";
import test from "node:test";
import type { CameraFocusParams } from "@neuro-coaster/protocol";
import { formatScorecard, runBenchmark } from "../packages/orchestrator/src/bench/runner.ts";
import { MockDirector } from "../packages/orchestrator/src/director/mock.ts";
import type { BuildMenuOption, DirectorWorldView } from "../packages/orchestrator/src/director/presenter.ts";
import {
  ParkDirector,
  type ActionExecutionFeedback,
  type DirectorEngine,
  type PlacementMenu,
  type SiteProposal,
} from "../packages/orchestrator/src/director/state-machine.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";

function makeStubWorld(): DirectorWorldView {
  return {
    snapshot: {
      hasUi: false,
      gameMode: "normal",
      gameSpeed: 4,
      paused: false,
      date: { year: 1, month: 0, day: 1, ticksElapsed: 100, monthTicks: 100 },
      parkName: "Stub Bench Park",
      parkOpen: true,
      cash: 100000,
      bankLoan: 100000,
      maxBankLoan: 200000,
      parkValue: 50000,
      companyValue: 50000,
      rating: 700,
      guests: 20,
      entranceFee: 0,
      mapSize: { x: 64, y: 64 },
      scenario: {
        name: "Stub",
        filename: "Stub.SC6",
        status: "inProgress",
        objectiveType: "guestsBy",
        objectiveGuests: 400,
        objectiveParkValue: 0,
        objectiveYear: 3,
      },
      weather: { climate: "warm", current: "sunny", temperature: 22, future: "sunny" },
      rideCount: 0,
      pluginTicks: 10,
    },
    rides: [],
    guests: {
      totalInPark: 20,
      lostCount: 0,
      hungryCount: 1,
      thirstyCount: 1,
      toiletCount: 0,
      tiredCount: 0,
      nauseousCount: 0,
      topThoughts: [],
      heatCells: [{ cellX: 2, cellY: 2, count: 20 }],
      sampleGuests: [],
    },
    staff: [],
    research: {
      funding: 2,
      priorities: ["rollercoaster"],
      inventedRides: [
        { category: "gentle", rideType: 33, objectIndex: 0, identifier: "MGR1", name: "Merry-Go-Round" },
        { category: "shop", rideType: 28, objectIndex: 1, identifier: "BURG", name: "Burger Bar" },
        { category: "thrill", rideType: 46, objectIndex: 2, identifier: "TWIST", name: "Twist" },
        { category: "rollercoaster", rideType: 52, objectIndex: 3, identifier: "WOOD", name: "Wooden Coaster" },
      ],
    },
    analysis: {
      cashHeadroom: 200000,
      zones: [{ id: 1, name: "Central", centerX: 32, centerY: 32, rideIds: [], buildableTiles: 50, trafficScore: 10 }],
      bottlenecks: [],
    },
  };
}

class OfflineMockEngine implements DirectorEngine {
  world = makeStubWorld();
  builtNames: string[] = [];
  staffHired = 0;

  async refreshWorld(): Promise<DirectorWorldView> {
    return this.world;
  }
  async listBuildCatalog(category: string): Promise<BuildMenuOption[]> {
    if (category === "gentle_ride") {
      return [{ number: 1, label: "Merry-Go-Round", rideItem: this.world.research.inventedRides[0] }];
    }
    if (category === "shop_stall") {
      return [{ number: 1, label: "Burger Bar", rideItem: this.world.research.inventedRides[1] }];
    }
    if (category === "thrill_ride") {
      return [{ number: 1, label: "Twist", rideItem: this.world.research.inventedRides[2] }];
    }
    if (category === "prebuilt_coaster") {
      return [{ number: 1, label: "Wooden Design", rideItem: this.world.research.inventedRides[3], td6Name: "Wooden Design" }];
    }
    return [];
  }
  async proposeSites(_c: string, opt: BuildMenuOption | null): Promise<{ itemName: string; proposals: SiteProposal[] }> {
    return {
      itemName: opt?.label ?? "Site",
      proposals: [{ choice: 1, summary: "Site (20,20)", cost: 5000, cameraTarget: { x: 640, y: 640 }, payload: {} }],
    };
  }
  async commitSite(menu: PlacementMenu, _p: SiteProposal, opts: { name?: string }): Promise<ActionExecutionFeedback> {
    const name = opts.name ?? menu.itemName;
    this.builtNames.push(name);
    return { ok: true, message: `Built "${name}".` };
  }
  async updateRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Updated ride" };
  }
  async demolishRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Demolished" };
  }
  async manageStaff(): Promise<ActionExecutionFeedback> {
    this.staffHired++;
    return { ok: true, message: "Hired staff" };
  }
  async manageFinances(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Updated finances" };
  }
  async focusCamera(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Focused" };
  }
  async previewCoordinates(_t: CameraFocusParams): Promise<void> {}
  async guestAction(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Guest updated" };
  }
  async resolveCrisis(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Resolved" };
  }
  async setGameSpeed(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Speed updated" };
  }
  async setPaused(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Pause updated" };
  }
  async updateHud(): Promise<void> {}
}

test("MockDirector autonomously executes balanced park build playbook over Neuro SDK WS", async () => {
  const mock = new MockDirector({ port: 0, thinkMs: 0, stepIntervalMs: 15 });
  await mock.start();

  const neuro = new NeuroClient({ wsUrl: mock.getWsUrl(), reconnectDelayMs: 50 });
  const engine = new OfflineMockEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (engine.builtNames.length >= 4 && engine.staffHired >= 2 && !director.getActiveMenu()) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(engine.builtNames.length, 4);
    assert.equal(engine.staffHired, 2);
    const stats = mock.getStats();
    assert.equal(stats.actionsRejected, 0);
    assert.equal(stats.forcesAnswered >= 4, true);
  } finally {
    director.stop();
    neuro.close();
    await mock.close();
  }
});

test("MockDirector with loop=true continues emitting valid actions beyond initial playbook", async () => {
  const mock = new MockDirector({ port: 0, thinkMs: 0, stepIntervalMs: 10, loop: true });
  await mock.start();

  const neuro = new NeuroClient({ wsUrl: mock.getWsUrl(), reconnectDelayMs: 50 });
  const engine = new OfflineMockEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (engine.builtNames.length >= 6 && mock.getStats().actionsAccepted >= 20) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(engine.builtNames.length >= 6, true);
    const stats = mock.getStats();
    assert.equal(stats.actionsAccepted >= 20, true);
    assert.equal(stats.actionsRejected, 0);
  } finally {
    director.stop();
    neuro.close();
    await mock.close();
  }
});

test("Headless Crazy Castle benchmark meets scorecard checks with zero rejected actions", async () => {
  const scorecard = await runBenchmark({
    targetDays: 4,
    maxWallMs: 25_000,
    speed: 4,
    thinkMs: 0,
    ipcPort: 19856,
    hostPort: 11902,
  });

  const summary = formatScorecard(scorecard);
  assert.equal(scorecard.passed, true, `Benchmark failed:\n${summary}`);
  assert.equal(scorecard.openRides >= 3, true);
  assert.equal(scorecard.unconnectedRides, 0);
  assert.equal(scorecard.staffCount >= 2, true);
  assert.equal(scorecard.finalRating >= 600, true);
  assert.equal(scorecard.mockStats.actionsRejected, 0);
});
