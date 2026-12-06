import assert from "node:assert/strict";
import fs from "node:fs";
import type net from "node:net";
import path from "node:path";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { LiveDirectorEngine } from "../packages/orchestrator/src/director/live-engine.ts";
import {
  formatInspectReport,
  type BuildMenuOption,
  type DirectorWorldView,
} from "../packages/orchestrator/src/director/presenter.ts";
import {
  ParkDirector,
  summarizeEngineErrors,
  type ActionExecutionFeedback,
  type CrisisEvent,
  type DirectorEngine,
  type PlacementMenu,
  type SiteProposal,
} from "../packages/orchestrator/src/director/state-machine.ts";
import { ACTION_CANCEL_BUILD, getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";

interface RecordedNeuroFrame {
  game: string;
  command: string;
  data?: Record<string, unknown>;
}

class MockNeuroServer {
  readonly wss: WebSocketServer;
  readonly port: number;
  readonly frames: RecordedNeuroFrame[] = [];
  private sockets = new Set<WebSocket>();
  private waiters: Array<{
    pred: (f: RecordedNeuroFrame) => boolean;
    resolve: (f: RecordedNeuroFrame) => void;
  }> = [];

  private constructor(wss: WebSocketServer, port: number) {
    this.wss = wss;
    this.port = port;
    wss.on("connection", (ws) => {
      this.sockets.add(ws);
      ws.on("close", () => this.sockets.delete(ws));
      ws.on("message", (raw) => {
        const parsed = JSON.parse(raw.toString("utf8")) as RecordedNeuroFrame;
        this.frames.push(parsed);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          if (this.waiters[i].pred(parsed)) {
            const w = this.waiters.splice(i, 1)[0];
            w.resolve(parsed);
          }
        }
      });
    });
  }

  static async start(): Promise<MockNeuroServer> {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const addr = wss.address() as net.AddressInfo;
    return new MockNeuroServer(wss, addr.port);
  }

  waitForFrame(
    pred: (f: RecordedNeuroFrame) => boolean,
    fromIndex = 0,
    timeoutMs = 5000,
  ): Promise<RecordedNeuroFrame> {
    const hit = this.frames.slice(fromIndex).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for Neuro frame"));
      }, timeoutMs);
      this.waiters.push({
        pred,
        resolve: (f) => {
          clearTimeout(timer);
          resolve(f);
        },
      });
    });
  }

  sendAction(id: string, name: string, args: Record<string, unknown> = {}): void {
    const sock = [...this.sockets][this.sockets.size - 1];
    if (!sock) throw new Error("No connected NeuroClient socket");
    sock.send(
      JSON.stringify({
        command: "action",
        data: { id, name, data: JSON.stringify(args) },
      }),
    );
  }

  sendRaw(frame: Record<string, unknown>): void {
    const sock = [...this.sockets][this.sockets.size - 1];
    if (!sock) throw new Error("No connected NeuroClient socket");
    sock.send(JSON.stringify(frame));
  }

  dropAllClients(): void {
    for (const s of this.sockets) {
      s.terminate();
    }
  }

  async close(): Promise<void> {
    for (const s of this.sockets) {
      s.terminate();
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

function makeMockWorld(weather = "sunny"): DirectorWorldView {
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

class MockDirectorEngine implements DirectorEngine {
  world = makeMockWorld();
  commits: Array<{ choice: number; name?: string; priceTenths?: number }> = [];
  previews: number[] = [];
  crisisResolutions: Array<{ kind: string; choice: number }> = [];

  async refreshWorld(): Promise<DirectorWorldView> {
    return this.world;
  }
  async listBuildCatalog(): Promise<BuildMenuOption[]> {
    return [{ number: 1, label: "Merry-Go-Round", rideItem: this.world.research.inventedRides[0] }];
  }
  async proposeSites(): Promise<{ itemName: string; proposals: SiteProposal[] }> {
    return {
      itemName: "Merry-Go-Round",
      proposals: [
        { choice: 1, summary: "Near entrance ($500)", cost: 5000, cameraTarget: { x: 320, y: 320 }, payload: {} },
        { choice: 2, summary: "East lake ($600)", cost: 6000, cameraTarget: { x: 640, y: 640 }, payload: {} },
      ],
    };
  }
  async commitSite(
    _menu: PlacementMenu,
    proposal: SiteProposal,
    opts: { name?: string; priceTenths?: number },
  ): Promise<ActionExecutionFeedback> {
    this.commits.push({ choice: proposal.choice, name: opts.name, priceTenths: opts.priceTenths });
    return { ok: true, message: `Built "${opts.name ?? "Merry-Go-Round"}" at site #${proposal.choice}.` };
  }
  async updateRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Updated ride." };
  }
  async demolishRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Demolished ride." };
  }
  async manageStaff(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Staff updated." };
  }
  async manageFinances(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Finances updated." };
  }
  async focusCamera(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Camera focused." };
  }
  async previewCoordinates(target: { x: number }): Promise<void> {
    this.previews.push(target.x);
  }
  async guestAction(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Guest action applied." };
  }
  async resolveCrisis(crisis: CrisisEvent, choice: number): Promise<ActionExecutionFeedback> {
    this.crisisResolutions.push({ kind: crisis.kind, choice });
    return { ok: true, message: `Resolved ${crisis.kind} with option ${choice}.` };
  }
  async setGameSpeed(speed: 1 | 2 | 3 | 4): Promise<ActionExecutionFeedback> {
    this.world.snapshot.gameSpeed = speed;
    return { ok: true, message: `Speed ${speed}` };
  }
  async setPaused(paused: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.paused = paused;
    return { ok: true, message: paused ? "Paused" : "Unpaused" };
  }
  async updateHud(): Promise<void> {}
}

test("ParkDirector registers PARK_DIRECTOR, enforces chaos toggle, and executes inspect_park", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new MockDirectorEngine();
  const director = new ParkDirector(neuro, engine, { chaosEnabled: false });

  try {
    await director.start();
    const reg = await srv.waitForFrame((f) => f.command === "actions/register");
    const names = ((reg.data?.actions ?? []) as Array<{ name: string }>).map((a) => a.name);
    assert.equal(names.includes("inspect_park"), true);
    assert.equal(names.includes("guest_action"), false);

    const idx = srv.frames.length;
    srv.sendAction("act-1", "inspect_park", { topic: "rides" });
    const res = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-1", idx);
    assert.equal(res.data?.success, true);

    const ctx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Merry-Go-Round 1"),
      idx,
    );
    assert.equal(ctx.command, "context");
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("ParkDirector transitions PARK_DIRECTOR <-> PLACEMENT_MODE, rejects stale menu_id, and commits site", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new MockDirectorEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const startupIdx = srv.frames.length;

    // Enter PLACEMENT_MODE via start_build
    let idx = srv.frames.length;
    srv.sendAction("act-build", "start_build", { category: "gentle_ride", item_number: 1 });
    const force = await srv.waitForFrame((f) => f.command === "actions/force", idx);
    assert.equal(director.getMode(), "PLACEMENT_MODE");
    const menuId = director.getActiveMenu()!.menuId;
    assert.equal(String(force.data?.state).includes(`menu_id=${menuId}`), true);

    // Preview site 2
    idx = srv.frames.length;
    srv.sendAction("act-prev", "preview_site", { menu_id: menuId, choice: 2 });
    const prevRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-prev", idx);
    assert.equal(prevRes.data?.success, true);
    assert.deepEqual(engine.previews, [640]);
    assert.equal(director.getMode(), "PLACEMENT_MODE");

    // Stale menu_id rejected
    idx = srv.frames.length;
    srv.sendAction("act-stale", "choose_site", { menu_id: menuId + 99, choice: 1 });
    const staleRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-stale", idx);
    assert.equal(staleRes.data?.success, false);
    assert.equal(director.getMode(), "PLACEMENT_MODE");

    // Commit site 1
    idx = srv.frames.length;
    srv.sendAction("act-choose", "choose_site", {
      menu_id: menuId,
      choice: 1,
      name: "Neuro Go Round",
      price_dollars: 2.5,
    });
    const chooseRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-choose", idx);
    assert.equal(chooseRes.data?.success, true);
    await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Neuro Go Round"),
      idx,
    );
    assert.equal(director.getMode(), "PARK_DIRECTOR");
    assert.deepEqual(engine.commits, [{ choice: 1, name: "Neuro Go Round", priceTenths: 25 }]);

    // Out-of-state choose_site back in PARK_DIRECTOR returns a clear rejection.
    idx = srv.frames.length;
    srv.sendAction("act-oos", "choose_site", { menu_id: menuId, choice: 1 });
    const oosRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-oos", idx);
    assert.equal(oosRes.data?.success, false);
    assert.equal(String(oosRes.data?.message).includes("No placement menu"), true);

    // Zero extra actions/register or actions/unregister frames should occur after startup.
    const churnFrames = srv.frames
      .slice(startupIdx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churnFrames, []);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("NeuroClient reconnects mid-PLACEMENT_MODE and restores actions and active force", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new MockDirectorEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    srv.sendAction("act-build", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force");
    const menuId = director.getActiveMenu()!.menuId;

    const dropIdx = srv.frames.length;
    srv.dropAllClients();

    const startup2 = await srv.waitForFrame((f) => f.command === "startup", dropIdx);
    assert.equal(startup2.command, "startup");
    const reg2 = await srv.waitForFrame((f) => f.command === "actions/register", dropIdx);
    const names2 = ((reg2.data?.actions ?? []) as Array<{ name: string }>).map((a) => a.name);
    const expectedStableNames = getStableActions({ chaosEnabled: false }).map((a) => a.name).sort();
    assert.deepEqual(names2.sort(), expectedStableNames);
    const force2 = await srv.waitForFrame((f) => f.command === "actions/force", dropIdx);
    assert.equal(String(force2.data?.state).includes(`menu_id=${menuId}`), true);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("ParkDirector triggers crisis actions/force on rain and falls back cleanly on timeout", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new MockDirectorEngine();
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 120, crisisCooldownMs: 5000 });

  try {
    await director.start();
    const idx = srv.frames.length;
    engine.world = makeMockWorld("rain");
    await director.checkWorldTriggers();

    const force = await srv.waitForFrame(
      (f) => f.command === "actions/force" && (f.data?.action_names as string[])?.[0] === "resolve_event",
      idx,
    );
    assert.equal(String(force.data?.state).includes("raining"), true);

    const ctx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("timed out -> default #1"),
      idx,
    );
    assert.equal(ctx.command, "context");
    assert.deepEqual(engine.crisisResolutions, [{ kind: "rain", choice: 1 }]);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("E2E live Crazy Castle: mock Neuro WS server drives ParkDirector to build a ride and hire staff", async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-director-e2e");
  const ipcPort = 19855;
  const hostPort = 11901;

  const srv = await MockNeuroServer.start();
  const launcher = new OpenRct2Launcher(config);
  const ipc = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new LiveDirectorEngine(ipc, config.rct2DataPath);
  const director = new ParkDirector(neuro, engine);

  try {
    launcher.start({ headless: true, userDataPath: testUserDir, ipcPort, hostPort });
    await ipc.connect();
    await director.start();

    await srv.waitForFrame((f) => f.command === "actions/register");

    // 1. Inspect research
    let idx = srv.frames.length;
    srv.sendAction("e2e-1", "inspect_park", { topic: "research" });
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Invented rides"), idx);

    // 2. Start build gentle_ride #1 -> PLACEMENT_MODE -> choose_site #1
    idx = srv.frames.length;
    srv.sendAction("e2e-2", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const menuId = director.getActiveMenu()!.menuId;

    idx = srv.frames.length;
    srv.sendAction("e2e-3", "choose_site", {
      menu_id: menuId,
      choice: 1,
      name: "Neuro Carousel",
      price_dollars: 2,
    });
    const builtCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Neuro Carousel"),
      idx,
      10_000,
    );
    assert.equal(String(builtCtx.data?.message).includes("Built"), true);

    // 3. Hire a handyman
    idx = srv.frames.length;
    srv.sendAction("e2e-4", "manage_staff", { action: "hire_handyman" });
    await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Handyman"),
      idx,
    );

    const [rides, staff] = await Promise.all([ipc.getRides(), ipc.getStaff()]);
    const builtRide = rides.find((r) => r.name === "Neuro Carousel");
    assert.ok(builtRide, "Expected Neuro Carousel in live OpenRCT2 rides");
    assert.equal(builtRide.status, "open");
    assert.equal(builtRide.stations[0]?.hasEntrance, true);
    assert.equal(builtRide.stations[0]?.hasExit, true);
    assert.equal(staff.some((s) => s.staffType === "handyman"), true);
  } finally {
    director.stop();
    neuro.close();
    ipc.close();
    await launcher.stop();
    await srv.close();
    fs.rmSync(testUserDir, { recursive: true, force: true });
  }
});

test("ParkDirector locks actions and camera focus until commitSite finishes building", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });

  let resolveCommit!: () => void;
  let resolveCommitStart!: () => void;
  const commitStarted = new Promise<void>((res) => {
    resolveCommitStart = res;
  });
  let commitDone = false;
  const events: string[] = [];
  let manualCameraCalls = 0;

  class DelayedBuildEngine extends MockDirectorEngine {
    override async commitSite(
      menu: PlacementMenu,
      proposal: SiteProposal,
      opts: { name?: string; priceTenths?: number },
    ): Promise<ActionExecutionFeedback> {
      events.push("commit_start");
      resolveCommitStart();
      await new Promise<void>((res) => {
        resolveCommit = res;
      });
      commitDone = true;
      events.push("commit_end");
      return super.commitSite(menu, proposal, opts);
    }

    override async focusCamera(): Promise<ActionExecutionFeedback> {
      events.push(commitDone ? "focus_after_commit" : "focus_mid_commit");
      return super.focusCamera();
    }
  }

  const engine = new DelayedBuildEngine();
  const director = new ParkDirector(neuro, engine, {
    onManualCamera: () => {
      manualCameraCalls++;
    },
  });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");

    let idx = srv.frames.length;
    srv.sendAction("b1", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const menuId = director.getActiveMenu()!.menuId;

    idx = srv.frames.length;
    const beforeManualCalls = manualCameraCalls;
    srv.sendAction("b2", "choose_site", { menu_id: menuId, choice: 1, name: "Slow Coaster" });
    await commitStarted;

    assert.equal(director.isBuildingRide(), true);
    assert.equal(director.isCameraBusy(), true);

    // Send a concurrent focus_camera mid-build; it must fail immediately (<500ms) without touching camera.
    srv.sendAction("f1", "focus_camera", { target_type: "guest" });
    const midRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "f1", idx);
    assert.equal(midRes.data?.success, false);
    assert.deepEqual(events, ["commit_start"]);

    resolveCommit();
    await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Slow Coaster"),
      idx,
    );

    assert.equal(director.isBuildingRide(), false);
    assert.equal(director.isCameraBusy(), false);
    assert.equal(manualCameraCalls >= beforeManualCalls + 2, true);
    // Stable action set: zero register/unregister churn during build transitions.
    const churnFrames = srv.frames
      .slice(idx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churnFrames, []);

    // Once build finishes, a subsequent focus_camera succeeds cleanly.
    const postIdx = srv.frames.length;
    srv.sendAction("f2", "focus_camera", { target_type: "guest" });
    const postRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "f2", postIdx);
    assert.equal(postRes.data?.success, true);
    assert.deepEqual(events, ["commit_start", "commit_end", "focus_after_commit"]);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("NeuroClient & schemas follow Neuro SDK v1 best practices", async () => {
  assert.equal("schema" in ACTION_CANCEL_BUILD, false, "Parameterless cancel_build should omit schema");

  const srv = await MockNeuroServer.start();
  const shutdownEvents: boolean[] = [];
  const neuro = new NeuroClient({
    wsUrl: `ws://127.0.0.1:${srv.port}`,
    reconnectDelayMs: 50,
    onShutdownGraceful: (wants) => {
      shutdownEvents.push(wants);
    },
  });

  try {
    await neuro.connect();
    await srv.waitForFrame((f) => f.command === "startup");

    // 1. Modified action schema unregisters before re-registering (v1 conflict avoidance).
    const idx1 = srv.frames.length;
    neuro.setActions([
      {
        name: "test_act",
        description: "Test v1",
        schema: { type: "object", properties: { a: { type: "integer" } }, required: ["a"], additionalProperties: false },
      },
    ]);
    await srv.waitForFrame((f) => f.command === "actions/register", idx1);

    const idx2 = srv.frames.length;
    neuro.setActions([
      {
        name: "test_act",
        description: "Test v2",
        schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false },
      },
    ]);
    await srv.waitForFrame((f) => f.command === "actions/register", idx2);
    const unregIdx = srv.frames.findIndex((f, i) => i >= idx2 && f.command === "actions/unregister");
    const regIdx = srv.frames.findIndex((f, i) => i >= idx2 && f.command === "actions/register");
    assert.equal(unregIdx >= idx2, true);
    assert.equal(regIdx > unregIdx, true, "Unregister must precede re-register when schema changes");

    // 2. forceActions defers sending actions/force while an action/result is pending and includes priority.
    let pendingActionHandled!: () => void;
    const actionSeen = new Promise<void>((res) => {
      pendingActionHandled = res;
    });
    const unsub = neuro.onAction((call) => {
      // Force called synchronously BEFORE sendActionResult must wait until action/result goes out.
      neuro.forceActions({
        actionNames: ["test_act"],
        state: "state",
        query: "pick now",
        priority: "high",
      });
      pendingActionHandled();
      // Still nothing sent yet until sendActionResult:
      const premIdx = srv.frames.findIndex((f) => f.command === "actions/force");
      assert.equal(premIdx, -1, "actions/force must not be emitted before pending action/result");
      neuro.sendActionResult(call.id, true, "ok");
    });

    const idx3 = srv.frames.length;
    srv.sendAction("act-pend", "test_act", { a: "x" });
    await actionSeen;
    const resultFrame = await srv.waitForFrame((f) => f.command === "action/result", idx3);
    const forceFrame = await srv.waitForFrame((f) => f.command === "actions/force", idx3);
    assert.equal(forceFrame.data?.priority, "high");
    const resPos = srv.frames.indexOf(resultFrame);
    const forcePos = srv.frames.indexOf(forceFrame);
    assert.equal(resPos >= idx3 && forcePos > resPos, true, "action/result must precede actions/force");
    unsub();

    // 3. shutdown/graceful -> shutdown/ready
    const idx4 = srv.frames.length;
    srv.sendRaw({ command: "shutdown/graceful", data: { wants_shutdown: true } });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(shutdownEvents, [true]);
    assert.equal(neuro.getWantsShutdown(), true);
    neuro.sendShutdownReady();
    const readyFrame = await srv.waitForFrame((f) => f.command === "shutdown/ready", idx4);
    assert.equal(readyFrame.command, "shutdown/ready");
  } finally {
    neuro.close();
    await srv.close();
  }
});

test("formatInspectReport uses sales/visitors labels for stalls/facilities and summarizeEngineErrors skips blanks", () => {
  const world = makeMockWorld();
  world.rides = [
    ...world.rides,
    {
      id: 2,
      name: "Castle Dogs",
      type: 28,
      classification: "stall",
      status: "open",
      price: [15],
      excitement: 0,
      intensity: 0,
      nausea: 0,
      runningCost: 15,
      totalProfit: 45,
      totalCustomers: 12,
      downtime: 0,
      stations: [{ x: 320, y: 320, z: 112, hasEntrance: false, hasExit: false }],
    },
    {
      id: 3,
      name: "Castle Info",
      type: 35,
      classification: "facility",
      status: "open",
      price: [25, 200],
      excitement: 0,
      intensity: 0,
      nausea: 0,
      runningCost: 15,
      totalProfit: 100,
      totalCustomers: 8,
      downtime: 0,
      stations: [{ x: 352, y: 320, z: 112, hasEntrance: false, hasExit: false }],
    },
  ];
  world.guests.topThoughts = [
    { type: "good_value", item: 2, count: 4 },
    { type: "very_clean", item: 65535, count: 9 },
  ];

  const ridesReport = formatInspectReport("rides", world);
  assert.equal(ridesReport.includes('Merry-Go-Round 1" [ride, open] price=$1.50 profit=$10 riders=30'), true);
  assert.equal(ridesReport.includes('Castle Dogs" [stall, open] price=$1.50 profit=$4.50 sales=12'), true);
  assert.equal(ridesReport.includes('Castle Info" [facility, open] price=$2.50/$20 profit=$10 visitors=8'), true);

  const guestsReport = formatInspectReport("guests", world);
  assert.equal(guestsReport.includes('good_value on "Castle Dogs" (4)'), true);
  assert.equal(guestsReport.includes("very_clean (9)"), true);

  assert.equal(
    summarizeEngineErrors([
      { ok: false, error: 2, errorTitle: "Can't change park entry fee", errorMessage: "", cost: 0 },
    ]),
    "Can't change park entry fee",
  );
  assert.equal(summarizeEngineErrors([{ ok: false, error: 7, cost: 0 }]), "error 7");
});
