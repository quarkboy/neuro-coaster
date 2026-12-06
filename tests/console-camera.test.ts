import assert from "node:assert/strict";
import type net from "node:net";
import test from "node:test";
import type { CameraFocusParams, HudStateParams } from "@neuro-coaster/protocol";
import WebSocket, { WebSocketServer } from "ws";
import { SessionController } from "../packages/orchestrator/src/console/controller.ts";
import { ConsoleServer } from "../packages/orchestrator/src/console/server.ts";
import { CameraDirector } from "../packages/orchestrator/src/director/camera-director.ts";
import type { BuildMenuOption, DirectorWorldView } from "../packages/orchestrator/src/director/presenter.ts";
import {
  ParkDirector,
  type ActionExecutionFeedback,
  type DirectorEngine,
  type PlacementMenu,
  type SiteProposal,
} from "../packages/orchestrator/src/director/state-machine.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";

interface RecordedFrame {
  command: string;
  data?: Record<string, unknown>;
}

async function startMockNeuro(): Promise<{
  port: number;
  frames: RecordedFrame[];
  waitFor: (pred: (f: RecordedFrame) => boolean, fromIdx?: number) => Promise<RecordedFrame>;
  sendAction: (id: string, name: string, args?: Record<string, unknown>) => void;
  close: () => Promise<void>;
}> {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const addr = wss.address() as net.AddressInfo;
  const frames: RecordedFrame[] = [];
  const sockets = new Set<WebSocket>();
  const waiters: Array<{ pred: (f: RecordedFrame) => boolean; resolve: (f: RecordedFrame) => void }> = [];

  wss.on("connection", (ws) => {
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString("utf8")) as RecordedFrame;
      frames.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(parsed);
        }
      }
    });
  });

  return {
    port: addr.port,
    frames,
    waitFor(pred, fromIdx = 0) {
      const hit = frames.slice(fromIdx).find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for Neuro frame")), 3000);
        waiters.push({
          pred,
          resolve: (f) => {
            clearTimeout(timer);
            resolve(f);
          },
        });
      });
    },
    sendAction(id, name, args = {}) {
      const sock = [...sockets][sockets.size - 1];
      if (!sock) throw new Error("No Neuro socket");
      sock.send(JSON.stringify({ command: "action", data: { id, name, data: JSON.stringify(args) } }));
    },
    async close() {
      for (const s of sockets) s.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

function makeWorld(): DirectorWorldView {
  return {
    snapshot: {
      hasUi: true,
      gameMode: "normal",
      gameSpeed: 1,
      paused: false,
      date: { year: 1, month: 0, day: 1, ticksElapsed: 50, monthTicks: 200 },
      parkName: "Stream Park",
      parkOpen: true,
      cash: 85000,
      bankLoan: 100000,
      maxBankLoan: 200000,
      parkValue: 40000,
      companyValue: 25000,
      rating: 680,
      guests: 42,
      entranceFee: 0,
      mapSize: { x: 80, y: 80 },
      scenario: {
        name: "Stream Scenario",
        filename: "Stream.SC6",
        status: "inProgress",
        objectiveType: "guestsBy",
        objectiveGuests: 400,
        objectiveParkValue: 0,
        objectiveYear: 3,
      },
      weather: { climate: "warm", current: "sunny", temperature: 22, future: "sunny" },
      rideCount: 2,
      pluginTicks: 50,
    },
    rides: [
      {
        id: 1,
        name: "Broken Coaster",
        type: 33,
        classification: "ride",
        status: "open",
        price: [20],
        excitement: 400,
        intensity: 300,
        nausea: 200,
        runningCost: 50,
        totalProfit: 1200,
        totalCustomers: 100,
        downtime: 15,
        stations: [{ x: 320, y: 320, z: 112, hasEntrance: true, hasExit: true }],
      },
      {
        id: 2,
        name: "Carousel",
        type: 33,
        classification: "ride",
        status: "open",
        price: [15],
        excitement: 150,
        intensity: 80,
        nausea: 50,
        runningCost: 20,
        totalProfit: 400,
        totalCustomers: 80,
        downtime: 0,
        stations: [{ x: 640, y: 640, z: 112, hasEntrance: true, hasExit: true }],
      },
    ],
    guests: {
      totalInPark: 42,
      lostCount: 0,
      hungryCount: 2,
      thirstyCount: 2,
      toiletCount: 0,
      tiredCount: 1,
      nauseousCount: 0,
      topThoughts: [],
      heatCells: [{ cellX: 3, cellY: 4, count: 30 }],
      sampleGuests: [],
    },
    staff: [],
    research: {
      funding: 2,
      priorities: ["gentle"],
      inventedRides: [
        {
          category: "gentle",
          rideType: 33,
          objectIndex: 0,
          identifier: "rct2.ride.mgr1",
          name: "Merry-Go-Round",
        },
      ],
    },
    analysis: {
      cashHeadroom: 185000,
      zones: [{ id: 1, name: "Central", centerX: 40, centerY: 40, rideIds: [1, 2], buildableTiles: 40, trafficScore: 30 }],
      bottlenecks: [],
    },
  };
}

class StubEngine implements DirectorEngine {
  world = makeWorld();
  hudUpdates: HudStateParams[] = [];
  cameraPans: CameraFocusParams[] = [];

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
        {
          choice: 1,
          summary: "Site (10,10)",
          cost: 4000,
          cameraTarget: { x: 320, y: 320, highlightTiles: [{ x: 320, y: 320 }] },
          payload: {},
        },
        {
          choice: 2,
          summary: "Site (15,15)",
          cost: 4000,
          cameraTarget: { x: 480, y: 480, highlightTiles: [{ x: 480, y: 480 }] },
          payload: {},
        },
      ],
    };
  }
  async commitSite(_m: PlacementMenu, p: SiteProposal): Promise<ActionExecutionFeedback> {
    return { ok: true, message: `Built at #${p.choice}` };
  }
  async updateRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Ride updated" };
  }
  async demolishRide(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Ride demolished" };
  }
  async manageStaff(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Staff hired" };
  }
  async manageFinances(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Finances updated" };
  }
  async focusCamera(opts: { targetId?: number }): Promise<ActionExecutionFeedback> {
    this.cameraPans.push({ x: (opts.targetId ?? 1) * 320, y: 320 });
    return { ok: true, message: `Focused ride #${opts.targetId ?? 1}` };
  }
  async previewCoordinates(target: CameraFocusParams): Promise<void> {
    this.cameraPans.push(target);
  }
  async guestAction(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Guest updated" };
  }
  async resolveCrisis(): Promise<ActionExecutionFeedback> {
    return { ok: true, message: "Crisis resolved" };
  }
  async setGameSpeed(speed: 1 | 2 | 3 | 4): Promise<ActionExecutionFeedback> {
    this.world.snapshot.gameSpeed = speed;
    return { ok: true, message: `Speed ${speed}` };
  }
  async setPaused(paused: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.paused = paused;
    return { ok: true, message: paused ? "Paused" : "Running" };
  }
  async setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    this.world.snapshot.parkOpen = open;
    return { ok: true, message: open ? "Opened" : "Closed" };
  }
  async updateHud(params: HudStateParams): Promise<void> {
    this.hudUpdates.push(params);
  }
}

test("CameraDirector cycles targets and yields during manual focus cooldown", async () => {
  const world = makeWorld();
  let clock = 10_000;
  const pans: CameraFocusParams[] = [];

  const cam = new CameraDirector({
    enabled: true,
    manualCooldownMs: 15_000,
    getWorld: () => world,
    focus: async (target) => {
      pans.push(target);
    },
    now: () => clock,
  });

  const t1 = await cam.tick();
  assert.equal(t1?.label, "Ride issue: Broken Coaster");

  const t2 = await cam.tick();
  assert.equal(t2?.label, "Broken Coaster");

  // Manual focus pauses auto-panning until cooldown passes.
  cam.noteManualFocus();
  clock += 5_000;
  assert.equal(await cam.tick(), null);

  clock += 12_000;
  const t3 = await cam.tick();
  assert.equal(t3?.label, "Carousel");

  cam.setEnabled(false);
  assert.equal(await cam.tick(), null);
  assert.equal(pans.length, 3);
});

test("CameraDirector yields when canPan returns false (e.g. during ride build)", async () => {
  const world = makeWorld();
  let building = true;
  const pans: CameraFocusParams[] = [];

  const cam = new CameraDirector({
    enabled: true,
    getWorld: () => world,
    canPan: () => !building,
    focus: async (target) => {
      pans.push(target);
    },
  });

  // Even without recent manual focus, auto-camera must not pan while canPan() is false.
  assert.equal(await cam.tick(), null);
  assert.equal(pans.length, 0);

  building = false;
  const resumed = await cam.tick();
  assert.equal(resumed?.label, "Ride issue: Broken Coaster");
  assert.equal(pans.length, 1);
});

test("ConsoleServer serves UI, pushes WS updates, toggles chaos/HUD/speed, nudges Neuro, and runs overrides", async () => {
  const mockNeuro = await startMockNeuro();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${mockNeuro.port}`, reconnectDelayMs: 50 });
  const engine = new StubEngine();
  const camera = new CameraDirector({
    enabled: true,
    getWorld: () => director.getWorldView(),
    focus: (t) => engine.previewCoordinates(t),
  });
  const director = new ParkDirector(neuro, engine, {
    chaosEnabled: false,
    hudVisible: true,
    autoPauseOnModal: false,
    onManualCamera: () => camera.noteManualFocus(),
  });
  const controller = new SessionController({ director, camera, engine, neuro });
  const server = new ConsoleServer({ host: "127.0.0.1", port: 0, controller });

  let wsClient: WebSocket | null = null;
  try {
    await director.start();
    await server.start();
    const baseUrl = server.getUrl();

    // 1. HTML pages & initial /api/state
    const htmlRes = await fetch(baseUrl);
    assert.equal(htmlRes.status, 200);
    assert.equal((await htmlRes.text()).includes("Neuro-Coaster Console"), true);

    const ovRes = await fetch(`${baseUrl}overlay`);
    assert.equal(ovRes.status, 200);
    assert.equal((await ovRes.text()).includes("Neuro-Coaster Overlay"), true);

    // Connect a WS client to verify live state pushes.
    const wsUpdates: Array<{ mode: string; settings: { chaosEnabled: boolean } }> = [];
    wsClient = new WebSocket(`ws://127.0.0.1:${server.getPort()}/ws`);
    await new Promise<void>((resolve) => wsClient!.once("open", resolve));
    wsClient.on("message", (raw) => {
      wsUpdates.push(JSON.parse(raw.toString("utf8")));
    });

    // 2. Toggle chaos, HUD visibility, autoPause, and gameSpeed via POST /api/settings
    const idx = mockNeuro.frames.length;
    const settingsRes = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chaosEnabled: true,
        hudVisible: false,
        autoCamera: false,
        autoPauseOnModal: true,
        gameSpeed: 3,
      }),
    });
    assert.equal(settingsRes.status, 200);
    const updated = await settingsRes.json();
    assert.equal(updated.settings.chaosEnabled, true);
    assert.equal(updated.settings.hudVisible, false);
    assert.equal(updated.settings.autoCamera, false);
    assert.equal(updated.settings.autoPauseOnModal, true);
    assert.equal(updated.settings.gameSpeed, 3);
    assert.equal(engine.hudUpdates.at(-1)?.visible, false);

    // Verify guest_action was registered with Neuro when chaos toggled on.
    const regFrame = await mockNeuro.waitFor((f) => f.command === "actions/register", idx);
    const regNames = ((regFrame.data?.actions ?? []) as Array<{ name: string }>).map((a) => a.name);
    assert.equal(regNames.includes("guest_action"), true);

    // 3. Nudge Neuro
    const nudgeIdx = mockNeuro.frames.length;
    const nudgeRes = await fetch(`${baseUrl}api/nudge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Build a coaster near the lake!" }),
    });
    assert.equal(nudgeRes.status, 200);
    const ctxFrame = await mockNeuro.waitFor(
      (f) => f.command === "context" && String(f.data?.message).includes("lake"),
      nudgeIdx,
    );
    assert.equal(ctxFrame.data?.silent, false);

    // 4. Enter PLACEMENT_MODE (verifying autoPauseOnModal pauses game and highlights all sites), then override cancel_build (unpauses & clears highlights)
    const buildIdx = mockNeuro.frames.length;
    mockNeuro.sendAction("b1", "start_build", { category: "gentle_ride", item_number: 1 });
    await mockNeuro.waitFor((f) => f.command === "actions/force", buildIdx);
    assert.equal(director.getMode(), "PLACEMENT_MODE");
    assert.equal(engine.world.snapshot.paused, true);
    assert.deepEqual(engine.hudUpdates.at(-1)?.highlightTiles, [
      { x: 320, y: 320 },
      { x: 480, y: 480 },
    ]);

    const cancelRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "cancel_build" }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(director.getMode(), "PARK_DIRECTOR");
    assert.equal(engine.world.snapshot.paused, false);
    assert.deepEqual(engine.hudUpdates.at(-1)?.highlightTiles, []);
    assert.equal(wsUpdates.length > 0, true);
  } finally {
    wsClient?.terminate();
    controller.dispose();
    await server.close();
    camera.stop();
    director.stop();
    neuro.close();
    await mockNeuro.close();
  }
});
