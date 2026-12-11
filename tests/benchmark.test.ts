import assert from "node:assert/strict";
import test from "node:test";
import { formatScorecard, runBenchmark } from "../packages/orchestrator/src/bench/runner.ts";
import { MockDirector } from "../packages/orchestrator/src/director/mock.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import type { BuildMenuOption } from "../packages/orchestrator/src/director/presenter.ts";
import type { DirectorWorldView } from "../packages/orchestrator/src/world/world-view.ts";
import type { BuildCategory } from "../packages/orchestrator/src/director/schemas.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { StubDirectorEngine, stubProposal } from "./helpers/stub-engine.ts";

function makeBenchWorld(): DirectorWorldView {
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
        { category: "transport", rideType: 6, objectIndex: 4, identifier: "MONO1", name: "Monorail" },
      ],
    },
    analysis: {
      cashHeadroom: 200000,
      zones: [{ id: 1, name: "Central", centerX: 32, centerY: 32, rideIds: [], buildableTiles: 50, trafficScore: 10 }],
      bottlenecks: [],
    },
  };
}

/** One buildable item per category, one site per item. */
class OfflineBenchEngine extends StubDirectorEngine {
  override world = makeBenchWorld();
  override proposals = [stubProposal(1, "Site (20,20)", 20, 20)];

  override async listBuildCatalog(category: BuildCategory): Promise<BuildMenuOption[]> {
    const rides = this.world.research.inventedRides;
    const byCategory: Partial<Record<BuildCategory, BuildMenuOption>> = {
      gentle_ride: { number: 1, label: "Merry-Go-Round", rideItem: rides[0] },
      shop_stall: { number: 1, label: "Burger Bar", rideItem: rides[1] },
      thrill_ride: { number: 1, label: "Twist", rideItem: rides[2] },
      prebuilt_coaster: { number: 1, label: "Wooden Design", rideItem: rides[3], td6Name: "Wooden Design" },
      transport_ride: { number: 1, label: "Monorail", rideItem: rides[4] },
    };
    const option = byCategory[category];
    return option ? [option] : [];
  }
}

test("MockDirector autonomously executes balanced park build playbook over Neuro SDK WS", async () => {
  const mock = new MockDirector({ port: 0, thinkMs: 0, stepIntervalMs: 15 });
  await mock.start();

  const neuro = new NeuroClient({ wsUrl: mock.getWsUrl(), reconnectDelayMs: 50 });
  const engine = new OfflineBenchEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (mock.isPlaybookDone() && !director.getActiveMenu()) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(mock.isPlaybookDone(), true, "the opening playbook runs to its end");
    // Four attractions and the transport ride.
    assert.equal(engine.commits.length, 5);
    assert.match(engine.commits[4]!.name ?? "", /Monorail/);
    assert.equal(engine.staffActions.length, 2);
    const stats = mock.getStats();
    assert.equal(stats.actionsRejected, 0);
    assert.equal(stats.forcesAnswered >= 5, true);
    // The park is furnished and decorated once the rides are in.
    assert.equal(stats.furnishJobsDone, 1);
    assert.equal(stats.decorateJobsDone, 1);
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
  const engine = new OfflineBenchEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const st = mock.getStats();
      if (engine.commits.length >= 7 && st.actionsAccepted >= 20 && st.furnishJobsDone >= 2) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(engine.commits.length >= 7, true);
    const stats = mock.getStats();
    assert.equal(stats.furnishJobsDone >= 2, true, "the loop keeps furnishing as the park grows");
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
    maxWallMs: 40_000,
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
  // A transport loop, path furniture and scenery, all counted from the map itself.
  assert.equal(scorecard.transportRides >= 1, true);
  assert.equal(scorecard.pathItemsAdded >= 4, true);
  assert.equal(scorecard.sceneryTilesAdded >= 4, true);
  for (const name of ["transport_ride_built", "paths_furnished", "scenery_placed"]) {
    assert.equal(scorecard.checks.find((c) => c.name === name)?.passed, true, name);
  }
});
