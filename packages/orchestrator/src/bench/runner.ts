import fs from "node:fs";
import path from "node:path";
import type { GameSpeed } from "@neuro-coaster/protocol";
import { loadConfig } from "../config.ts";
import { MockDirector, type MockDirectorStats } from "../director/mock.ts";
import { formatDollars } from "../director/currency.ts";
import { formatDate } from "../director/presenter.ts";
import { createSession } from "../session/session.ts";
import { rideDoors } from "../world/analyzer.ts";
import type { TileGrid } from "../world/tile-grid.ts";

interface BenchmarkOptions {
  scenarioPath?: string;
  targetDays?: number;
  targetTicks?: number;
  maxWallMs?: number;
  speed?: GameSpeed;
  thinkMs?: number;
  ipcPort?: number;
  hostPort?: number;
  jsonOutPath?: string;
}

interface BenchmarkCheck {
  name: string;
  passed: boolean;
  detail: string;
}

interface BenchmarkScorecard {
  scenario: string;
  parkName: string;
  passed: boolean;
  wallMs: number;
  elapsedTicks: number;
  finalDate: string;
  scenarioStatus: string;
  finalCash: number;
  finalLoan: number;
  finalRating: number;
  finalGuests: number;
  lostGuests: number;
  totalRides: number;
  openRides: number;
  unconnectedRides: number;
  staffCount: number;
  /** Open rides with two or more stations: the transport loop the mock builds. */
  transportRides: number;
  /** Path tiles that gained a bench, bin or lamp during the run. */
  pathItemsAdded: number;
  /** Tiles that gained small scenery during the run. */
  sceneryTilesAdded: number;
  mockStats: MockDirectorStats;
  checks: BenchmarkCheck[];
}

export async function runBenchmark(options: BenchmarkOptions = {}): Promise<BenchmarkScorecard> {
  const config = loadConfig(
    options.scenarioPath ? { defaultScenario: options.scenarioPath } : {},
  );
  const ipcPort = options.ipcPort ?? 19860 + Math.floor(Math.random() * 500);
  const hostPort = options.hostPort ?? 11910 + Math.floor(Math.random() * 500);
  const speed = options.speed ?? 4;
  const targetTicks =
    options.targetTicks ?? Math.max(400, (options.targetDays ?? 5) * 530);
  const maxWallMs = options.maxWallMs ?? 45_000;
  const userDataPath = path.join(config.rootDir, `run/bench-user-${process.pid}-${Date.now()}`);

  const mock = new MockDirector({
    port: 0,
    thinkMs: options.thinkMs ?? 0,
    stepIntervalMs: 60,
  });
  await mock.start();
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: mock.getWsUrl(),
    launch: { userDataPath, ipcPort, hostPort },
    ipcRequestTimeoutMs: 15_000,
    director: { crisisTimeoutMs: 1500 },
  });
  const { ipc, engine, director } = session;

  const startedAt = Date.now();

  try {
    await session.connect();
    await engine.setParkOpen(true);
    await engine.setGameSpeed(speed);

    const initialSnap = await ipc.getSnapshot();
    const initialTicks = initialSnap.date.ticksElapsed;

    const landscapeBefore = countLandscaping(await session.world.getGrid());

    await session.startDirector();

    while (Date.now() - startedAt < maxWallMs) {
      await new Promise((r) => setTimeout(r, 250));
      const snap = await ipc.getSnapshot();
      const elapsed = snap.date.ticksElapsed - initialTicks;
      if (snap.scenario.status !== "inProgress") {
        break;
      }
      // The opening playbook is what the scorecard measures, so let it finish.
      if (elapsed >= targetTicks && !director.getActiveMenu() && mock.isPlaybookDone()) {
        break;
      }
    }

    const [finalSnap, rides, guests, staff] = await Promise.all([
      ipc.getSnapshot(),
      ipc.getRides(),
      ipc.getGuestsSummary(),
      ipc.getStaff(),
    ]);

    const openRides = rides.filter((r) => r.status === "open").length;
    const unconnectedRides = rides.filter((r) => {
      const doors = rideDoors(r);
      return r.classification === "ride" && (!doors.entrance || !doors.exit);
    }).length;
    const transportRides = rides.filter(
      (r) => r.status === "open" && r.stations.length >= 2 && r.stations.every((s) => s.hasEntrance && s.hasExit),
    ).length;
    const landscapeAfter = countLandscaping(await session.world.getGrid());
    const pathItemsAdded = landscapeAfter.pathItems - landscapeBefore.pathItems;
    const sceneryTilesAdded = landscapeAfter.sceneryTiles - landscapeBefore.sceneryTiles;
    const mockStats = mock.getStats();
    const lostRatio = guests.totalInPark > 0 ? guests.lostCount / guests.totalInPark : 0;

    const checks: BenchmarkCheck[] = [
      {
        name: "attractions_built",
        passed: openRides >= 3,
        detail: `${openRides} open attractions (target >= 3)`,
      },
      {
        name: "all_rides_connected",
        passed: unconnectedRides === 0,
        detail: `${unconnectedRides} unconnected rides`,
      },
      {
        name: "staff_hired",
        passed: staff.length >= 2,
        detail: `${staff.length} staff hired (target >= 2)`,
      },
      {
        name: "park_rating_healthy",
        passed: finalSnap.rating >= 600,
        detail: `rating ${finalSnap.rating}/999 (target >= 600)`,
      },
      {
        name: "no_lost_guest_trap",
        passed: guests.totalInPark < 15 || lostRatio <= 0.15,
        detail: `${guests.lostCount}/${guests.totalInPark} lost (${(lostRatio * 100).toFixed(1)}%)`,
      },
      {
        name: "transport_ride_built",
        passed: transportRides >= 1,
        detail: `${transportRides} open two-station ride(s) (target >= 1)`,
      },
      {
        name: "paths_furnished",
        passed: pathItemsAdded >= 4 && mockStats.furnishJobsDone >= 1,
        detail: `${pathItemsAdded} path item(s) added in ${mockStats.furnishJobsDone} job(s) (target >= 4)`,
      },
      {
        name: "scenery_placed",
        passed: sceneryTilesAdded >= 4 && mockStats.decorateJobsDone >= 1,
        detail: `${sceneryTilesAdded} scenery tile(s) added in ${mockStats.decorateJobsDone} job(s) (target >= 4)`,
      },
      {
        name: "zero_rejected_actions",
        passed: mockStats.actionsRejected === 0,
        detail: `${mockStats.actionsRejected} rejected (${mockStats.lastError ?? "none"})`,
      },
    ];

    const scorecard: BenchmarkScorecard = {
      scenario: finalSnap.scenario.filename || path.basename(config.defaultScenario),
      parkName: finalSnap.parkName,
      passed: checks.every((c) => c.passed),
      wallMs: Date.now() - startedAt,
      elapsedTicks: finalSnap.date.ticksElapsed - initialTicks,
      finalDate: formatDate(finalSnap.date),
      scenarioStatus: finalSnap.scenario.status,
      finalCash: finalSnap.cash,
      finalLoan: finalSnap.bankLoan,
      finalRating: finalSnap.rating,
      finalGuests: finalSnap.guests,
      lostGuests: guests.lostCount,
      totalRides: rides.length,
      openRides,
      unconnectedRides,
      staffCount: staff.length,
      transportRides,
      pathItemsAdded,
      sceneryTilesAdded,
      mockStats,
      checks,
    };

    if (options.jsonOutPath) {
      fs.mkdirSync(path.dirname(options.jsonOutPath), { recursive: true });
      fs.writeFileSync(options.jsonOutPath, JSON.stringify(scorecard, null, 2) + "\n", "utf8");
    }

    return scorecard;
  } finally {
    await session.close();
    await mock.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
}

/** How much path furniture and small scenery the park has. */
function countLandscaping(grid: TileGrid): { pathItems: number; sceneryTiles: number } {
  let pathItems = 0;
  let sceneryTiles = 0;
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (t?.pathHasAddition) pathItems++;
      for (const path of t?.upperPaths ?? []) if (path.pathHasAddition) pathItems++;
      if (t?.hasSmallScenery) sceneryTiles++;
    }
  }
  return { pathItems, sceneryTiles };
}

export function formatScorecard(sc: BenchmarkScorecard): string {
  const lines = [
    `=== Neuro-Coaster Benchmark Scorecard (${sc.passed ? "PASS" : "FAIL"}) ===`,
    `Scenario: ${sc.parkName} (${sc.scenario}) | Status: ${sc.scenarioStatus}`,
    `Time: ${sc.finalDate} | Elapsed ticks: ${sc.elapsedTicks} | Wall time: ${(sc.wallMs / 1000).toFixed(1)}s`,
    `KPIs: Cash=${formatDollars(sc.finalCash)}, Loan=${formatDollars(sc.finalLoan)}, Guests=${sc.finalGuests}, Rating=${sc.finalRating}/999`,
    `Park: OpenRides=${sc.openRides}/${sc.totalRides}, Unconnected=${sc.unconnectedRides}, Staff=${sc.staffCount}, LostGuests=${sc.lostGuests}`,
    `Additions: TransportRides=${sc.transportRides}, PathItems=+${sc.pathItemsAdded}, SceneryTiles=+${sc.sceneryTilesAdded}`,
    `SDK: Sent=${sc.mockStats.actionsSent}, Accepted=${sc.mockStats.actionsAccepted}, Rejected=${sc.mockStats.actionsRejected}, Forces=${sc.mockStats.forcesAnswered}`,
    "Checks:",
    ...sc.checks.map((c) => `  [${c.passed ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`),
  ];
  return lines.join("\n");
}
