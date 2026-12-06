import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../bridge/launcher.ts";
import { loadConfig } from "../config.ts";
import { LiveDirectorEngine } from "../director/live-engine.ts";
import { MockDirector, type MockDirectorStats } from "../director/mock.ts";
import { formatDate, formatDollars } from "../director/presenter.ts";
import { ParkDirector } from "../director/state-machine.ts";
import { NeuroClient } from "../neuro/client.ts";

export interface BenchmarkOptions {
  scenarioPath?: string;
  targetDays?: number;
  targetTicks?: number;
  maxWallMs?: number;
  speed?: 1 | 2 | 3 | 4;
  thinkMs?: number;
  ipcPort?: number;
  hostPort?: number;
  jsonOutPath?: string;
}

export interface BenchmarkCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface BenchmarkScorecard {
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

  const launcher = new OpenRct2Launcher(config);
  const ipc = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  const mock = new MockDirector({
    port: 0,
    thinkMs: options.thinkMs ?? 0,
    stepIntervalMs: 60,
  });

  const startedAt = Date.now();
  let director: ParkDirector | null = null;
  let neuro: NeuroClient | null = null;

  try {
    await mock.start();
    launcher.start({
      headless: true,
      userDataPath,
      ipcPort,
      hostPort,
    });
    await ipc.connect();

    const engine = new LiveDirectorEngine(ipc, config.rct2DataPath);
    await engine.setParkOpen?.(true);
    await engine.setGameSpeed(speed);

    const initialSnap = await ipc.getSnapshot();
    const initialTicks = initialSnap.date.ticksElapsed;

    neuro = new NeuroClient({ wsUrl: mock.getWsUrl(), reconnectDelayMs: 50 });
    director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 1500 });
    ipc.onEvent((evt) => {
      void director!.handlePluginEvent(evt);
    });

    await director.start();

    while (Date.now() - startedAt < maxWallMs) {
      await new Promise((r) => setTimeout(r, 250));
      const snap = await ipc.getSnapshot();
      const elapsed = snap.date.ticksElapsed - initialTicks;
      if (snap.scenario.status !== "inProgress") {
        break;
      }
      if (elapsed >= targetTicks && !director.getActiveMenu()) {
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
    const unconnectedRides = rides.filter(
      (r) =>
        r.classification === "ride" &&
        r.stations.some((s) => !s.hasEntrance || !s.hasExit),
    ).length;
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
      mockStats,
      checks,
    };

    if (options.jsonOutPath) {
      fs.mkdirSync(path.dirname(options.jsonOutPath), { recursive: true });
      fs.writeFileSync(options.jsonOutPath, JSON.stringify(scorecard, null, 2) + "\n", "utf8");
    }

    return scorecard;
  } finally {
    director?.stop();
    neuro?.close();
    ipc.close();
    await launcher.stop();
    await mock.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
}

export function formatScorecard(sc: BenchmarkScorecard): string {
  const lines = [
    `=== Neuro-Coaster Benchmark Scorecard (${sc.passed ? "PASS" : "FAIL"}) ===`,
    `Scenario: ${sc.parkName} (${sc.scenario}) | Status: ${sc.scenarioStatus}`,
    `Time: ${sc.finalDate} | Elapsed ticks: ${sc.elapsedTicks} | Wall time: ${(sc.wallMs / 1000).toFixed(1)}s`,
    `KPIs: Cash=${formatDollars(sc.finalCash)}, Loan=${formatDollars(sc.finalLoan)}, Guests=${sc.finalGuests}, Rating=${sc.finalRating}/999`,
    `Park: OpenRides=${sc.openRides}/${sc.totalRides}, Unconnected=${sc.unconnectedRides}, Staff=${sc.staffCount}, LostGuests=${sc.lostGuests}`,
    `SDK: Sent=${sc.mockStats.actionsSent}, Accepted=${sc.mockStats.actionsAccepted}, Rejected=${sc.mockStats.actionsRejected}, Forces=${sc.mockStats.forcesAnswered}`,
    "Checks:",
    ...sc.checks.map((c) => `  [${c.passed ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`),
  ];
  return lines.join("\n");
}
