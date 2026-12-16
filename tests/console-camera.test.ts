import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import WebSocket from "ws";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { SessionController } from "../packages/orchestrator/src/console/controller.ts";
import { ConsoleServer } from "../packages/orchestrator/src/console/server.ts";
import { CameraDirector } from "../packages/orchestrator/src/director/camera-director.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import type { DirectorWorldView } from "../packages/orchestrator/src/world/world-view.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { StreamManager } from "../packages/orchestrator/src/session/stream-manager.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine } from "./helpers/stub-engine.ts";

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
      weather: { climate: "warm", current: "sunny", temperature: 22 },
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

/** A stage that draws nothing but records where the camera was sent. */
class RecordingStage extends HeadlessStage {
  pans: Array<{ x: number; y: number; source: string }> = [];
  protected override async moveCamera(target: { x: number; y: number }, source: string): Promise<void> {
    this.pans.push({ x: target.x, y: target.y, source });
  }
}

test("CameraDirector cycles targets and yields after a deliberate focus and when disabled", async () => {
  const world = makeWorld();
  let clock = 10_000;
  let enabled = true;
  const stage = new RecordingStage({ manualCooldownMs: 15_000, now: () => clock });
  const cam = new CameraDirector({ stage, getWorld: () => world, enabled: () => enabled });

  assert.equal((await cam.tick())?.label, "Ride issue: Broken Coaster");
  assert.equal((await cam.tick())?.label, "Broken Coaster");

  // A deliberate focus (Neuro, operator, a build) pauses auto-panning until the cooldown passes.
  await stage.focus({ x: 0, y: 0 });
  clock += 5_000;
  assert.equal(await cam.tick(), null);

  clock += 12_000;
  assert.equal((await cam.tick())?.label, "Carousel");

  enabled = false;
  assert.equal(await cam.tick(), null);
  assert.deepEqual(
    stage.pans.map((p) => p.source),
    ["auto", "auto", "manual", "auto"],
  );
});

test("CameraDirector yields while the stage is held (placement menu, build) and for a beat afterwards", async () => {
  const world = makeWorld();
  let clock = 100_000;
  const stage = new RecordingStage({ manualCooldownMs: 15_000, now: () => clock });
  const cam = new CameraDirector({ stage, getWorld: () => world });

  const releaseMenu = stage.hold("placement menu");
  const releaseBuild = stage.hold("build");
  clock += 60_000;
  assert.equal(await cam.tick(), null);

  releaseMenu();
  assert.equal(await cam.tick(), null, "still held by the build");
  releaseBuild();
  assert.equal(await cam.tick(), null, "no auto-pan the instant a scripted sequence ends");

  clock += 15_000;
  assert.equal((await cam.tick())?.label, "Ride issue: Broken Coaster");
  assert.equal(stage.pans.length, 1);
});

test("ConsoleServer serves UI, pushes WS updates, toggles chaos/HUD/speed, nudges Neuro, and runs overrides", async () => {
  const mockNeuro = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${mockNeuro.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  engine.world = makeWorld();
  const settings = new SettingsStore({ chaosEnabled: false, hudVisible: true, autoPauseOnModal: false });
  const director = new ParkDirector(neuro, engine, { settings });
  const controller = new SessionController({ director, settings, neuro });
  for (const host of ["0.0.0.0", "::", "example.org", "192.168.1.2"]) {
    assert.throws(() => new ConsoleServer({ host, port: 0, controller, authToken: " " }), /CONSOLE_TOKEN/);
    assert.doesNotThrow(() => new ConsoleServer({ host, port: 0, controller, authToken: "test" }));
  }
  const server = new ConsoleServer({ host: "127.0.0.1", port: 0, controller });

  let wsClient: WebSocket | null = null;
  try {
    await director.start();
    await server.start();
    const baseUrl = server.getUrl();

    const forged = await new Promise<number | undefined>((resolve, reject) => {
      http.get(baseUrl + "api/state", { headers: { Host: "other.example", Origin: "http://other.example" } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    assert.equal(forged, 403);
    assert.equal((await fetch(baseUrl + "api/state", { headers: { Origin: baseUrl.slice(0, -1) } })).status, 200);
    await assert.rejects(openSocket(baseUrl.replace("http:", "ws:") + "ws", "null"), /403/);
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
    assert.equal(settings.get().coasterMode, "engineering");
    const settingsRes = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chaosEnabled: true,
        hudVisible: false,
        autoCamera: false,
        coasterMode: "assisted",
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
    assert.equal(updated.settings.coasterMode, "assisted");
    const invalid = await fetch(`${baseUrl}api/settings`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coasterMode: "invalid" }),
    });
    assert.equal((await invalid.json()).settings.coasterMode, "assisted");
    assert.equal(updated.settings.gameSpeed, 3);
    assert.equal(engine.world.snapshot.gameSpeed, 3, "the speed setting is applied to the game");
    assert.deepEqual(settings.get().autoCamera, false);

    // Malformed fields in the patch are ignored, not applied.
    const badRes = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chaosEnabled: "yes", gameSpeed: 9 }),
    });
    const afterBad = await badRes.json();
    assert.equal(afterBad.settings.chaosEnabled, true);
    assert.equal(afterBad.settings.gameSpeed, 3);
    assert.equal(engine.hudUpdates.at(-1)?.visible, false);

    // Verify guest_action was registered with Neuro when chaos toggled on.
    const regFrame = await mockNeuro.waitForFrame((f) => f.command === "actions/register", idx);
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
    const ctxFrame = await mockNeuro.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("lake"),
      nudgeIdx,
    );
    assert.equal(ctxFrame.data?.silent, false);

    // 4. Enter PLACEMENT_MODE (autoPauseOnModal pauses the game), then override cancel_build (unpauses, clears the stage)
    const buildIdx = mockNeuro.frames.length;
    mockNeuro.sendAction("b1", "start_build", { category: "gentle_ride", item_number: 1 });
    await mockNeuro.waitForFrame((f) => f.command === "actions/force", buildIdx);
    assert.equal(director.getMode(), "PLACEMENT_MODE");
    assert.equal(engine.world.snapshot.paused, true);
    assert.equal(engine.hudUpdates.at(-1)?.mode, "PLACEMENT_MODE");
    assert.equal(engine.placementsEnded, 0);

    const cancelRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "cancel_build" }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(director.getMode(), "PARK_DIRECTOR");
    assert.equal(engine.world.snapshot.paused, false);
    assert.equal(engine.placementsEnded, 1);
    assert.equal(engine.hudUpdates.at(-1)?.mode, "PARK_DIRECTOR");

    // 5. Other overrides take their turn on the director's queue.
    const hireRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "hire_mechanic" }),
    });
    assert.equal((await hireRes.json()).ok, true);
    assert.deepEqual(engine.staffActions, ["hire_mechanic"]);
    assert.equal(wsUpdates.length > 0, true);
  } finally {
    wsClient?.terminate();
    controller.dispose();
    await server.close();
    director.stop();
    neuro.close();
    await mockNeuro.close();
  }
});

test("StreamManager + ConsoleServer supports remote start, pause/resume, game speed changes, stop, restart, and bearer token auth", async () => {
  const token = "secret-stream-key";
  const authHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
  const mockNeuro = await MockNeuroServer.start();
  let activeEngine: StubDirectorEngine | null = null;
  const launchVersusHistory: boolean[] = [];

  const manager = new StreamManager({
    config: loadConfig(),
    initialConfig: { mock: false, neuroWsUrl: `ws://127.0.0.1:${mockNeuro.port}` },
    createRuntime: async (launchCfg) => {
      launchVersusHistory.push(launchCfg.versus);
      const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${mockNeuro.port}`, reconnectDelayMs: 50 });
      const engine = new StubDirectorEngine();
      engine.world = makeWorld();
      activeEngine = engine;
      const settings = new SettingsStore({
        chaosEnabled: launchCfg.chaosEnabled,
        hudVisible: launchCfg.hudVisible,
        autoCamera: launchCfg.autoCamera,
        autoPauseOnModal: launchCfg.autoPauseOnModal,
        coasterMode: launchCfg.coasterMode,
        motorSpeed: launchCfg.motorSpeed,
        gameSpeed: launchCfg.gameSpeed,
      });
      const director = new ParkDirector(neuro, engine, { settings });
      const controller = new SessionController({
        director,
        settings,
        neuro,
        agents: launchCfg.versus
          ? [
              { id: "neuro", name: "Neuro", director, settings, neuro },
              { id: "evil", name: "Evil", director, settings, neuro },
            ]
          : undefined,
      });
      await director.start();
      return {
        controller,
        stop: async () => {
          controller.dispose();
          director.stop();
          neuro.close();
          activeEngine = null;
        },
      };
    },
  });

  const server = new ConsoleServer({
    host: "127.0.0.1",
    port: 0,
    controller: manager,
    authToken: token,
  });

  let wsAuthed: WebSocket | null = null;
  try {
    await server.start();
    const baseUrl = server.getUrl();

    // 1. Token auth enforces 401 without token and allows Bearer token.
    const unauthState = await fetch(`${baseUrl}api/state`);
    assert.equal(unauthState.status, 401);
    const unauthStart = await fetch(`${baseUrl}api/game/start`, { method: "POST" });
    assert.equal(unauthStart.status, 401);

    const socketUrl = baseUrl.replace("http:", "ws:") + "ws";
    await assert.rejects(openSocket(socketUrl), /401/);
    await assert.rejects(openSocket(socketUrl + "?token=" + encodeURIComponent(token), "https://other.example"), /403/);
    for (const origin of ["null", "https://other.example", baseUrl + "path"]) {
      const denied = await fetch(baseUrl + "api/game/start", { method: "POST", headers: { ...authHeaders, Origin: origin } });
      assert.equal(denied.status, 403);
    }

    const standbyRes = await fetch(`${baseUrl}api/state`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(standbyRes.status, 200);
    const standby = await standbyRes.json();
    assert.equal(standby.stream.phase, "stopped");
    assert.equal(standby.park, null);
    assert.equal(standby.settings.coasterMode, "engineering");
    const selection = await fetch(`${baseUrl}api/settings`, {
      method: "POST", headers: authHeaders, body: JSON.stringify({ coasterMode: "assisted" }),
    });
    assert.equal((await selection.json()).settings.coasterMode, "assisted");
    assert.equal(Array.isArray(standby.stream.scenarios), true);

    const wsStates: Array<{ stream?: { phase: string }; park?: { paused: boolean; gameSpeed: number } | null }> = [];
    wsAuthed = new WebSocket(socketUrl + "?token=" + encodeURIComponent(token), { origin: baseUrl.slice(0, -1) });
    await new Promise<void>((resolve) => wsAuthed!.once("open", resolve));
    wsAuthed.on("message", (raw) => {
      wsStates.push(JSON.parse(raw.toString("utf8")));
    });

    // 2. Remote start transitions from standby to running.
    const startRes = await fetch(`${baseUrl}api/game/start`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ headless: true }),
    });
    assert.equal(startRes.status, 200);
    assert.equal((await startRes.json()).ok, true);
    assert.notEqual(activeEngine, null);

    const runningState = await (await fetch(`${baseUrl}api/state`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(runningState.stream.phase, "running");
    assert.equal(runningState.settings.coasterMode, "assisted");
    assert.notEqual(runningState.park, null);

    // 3. Explicit remote pause and resume.
    const pauseRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "set_paused", paused: true }),
    });
    assert.equal((await pauseRes.json()).ok, true);
    assert.equal(activeEngine!.world.snapshot.paused, true);

    const resumeRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "set_paused", paused: false }),
    });
    assert.equal((await resumeRes.json()).ok, true);
    assert.equal(activeEngine!.world.snapshot.paused, false);

    const speedChanges: number[] = [];
    const setSpeed = activeEngine!.setGameSpeed.bind(activeEngine!);
    activeEngine!.setGameSpeed = speed => {
      speedChanges.push(speed);
      return setSpeed(speed);
    };
    // 4. Remote game speed controls (4 = 8x, 2 = 2x).
    const speed4Res = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "set_speed", speed: 4 }),
    });
    assert.equal((await speed4Res.json()).ok, true);
    assert.equal(activeEngine!.world.snapshot.gameSpeed, 4);

    const speed2Res = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "set_speed", speed: 2 }),
    });
    assert.equal((await speed2Res.json()).ok, true);
    assert.equal(activeEngine!.world.snapshot.gameSpeed, 2);
    assert.deepEqual(speedChanges, [4, 2]);

    // 5. Remote stop returns console to stopped standby while ConsoleServer stays alive.
    const stopRes = await fetch(`${baseUrl}api/game/stop`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal((await stopRes.json()).ok, true);
    assert.equal(activeEngine, null);

    const stoppedState = await (await fetch(`${baseUrl}api/state`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(stoppedState.stream.phase, "stopped");
    assert.equal(stoppedState.park, null);

    // 6. Remote restart launches again with updated options (versus: true).
    const restartRes = await fetch(`${baseUrl}api/game/restart`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ versus: true }),
    });
    assert.equal(restartRes.status, 200);
    assert.equal((await restartRes.json()).ok, true);
    assert.equal(launchVersusHistory.at(-1), true);

    const restartedState = await (await fetch(`${baseUrl}api/state`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(restartedState.stream.phase, "running");
    assert.equal(restartedState.multiAgent, true);
    assert.equal(restartedState.settings.coasterMode, "assisted");
    assert.equal(wsStates.some((s) => s.stream?.phase === "running"), true);
  } finally {
    wsAuthed?.terminate();
    await manager.stopGame().catch(() => {});
    manager.dispose();
    await server.close();
    await mockNeuro.close();
  }
});

function openSocket(url: string, origin?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin, handshakeTimeout: 3000 });
    ws.once("error", reject);
    ws.once("open", () => { ws.close(); resolve(); });
  });
}
