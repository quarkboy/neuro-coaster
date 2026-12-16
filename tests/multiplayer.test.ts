import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  encodeMapTiles,
  tileKey,
  tileToWorld,
  type IpcEvent,
  type SiteReservationInfo,
  type TileSummary,
} from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { SessionController } from "../packages/orchestrator/src/console/controller.ts";
import { ConsoleServer } from "../packages/orchestrator/src/console/server.ts";
import { MockDirector } from "../packages/orchestrator/src/director/mock.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { EngineCatalog } from "../packages/orchestrator/src/director/live/catalog.ts";
import { SceneRunner, type LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import { overlapsReservedTiles, proposeSites } from "../packages/orchestrator/src/director/live/proposals.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { createMultiAgentSession, ScopedStage, type SpotlightLease } from "../packages/orchestrator/src/session/multi-session.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { HeadlessStage, type Stage } from "../packages/orchestrator/src/stage/stage.ts";
import { WorldModel } from "../packages/orchestrator/src/world/world-model.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { makeStubWorld, StubDirectorEngine } from "./helpers/stub-engine.ts";

function makeTile(x: number, y: number, overrides: Partial<TileSummary> = {}): TileSummary {
  return {
    x,
    y,
    surfaceZ: 112,
    slope: 0,
    waterHeight: 0,
    owned: true,
    hasRights: false,
    hasPath: false,
    pathZ: 0,
    pathIsQueue: false,
    pathSlopeDir: null,
    pathEdges: 0,
    hasTrack: false,
    hasScenery: false,
    hasEntrance: false,
    spans: [],
    ...overrides,
  };
}

test("WorldModel reads a changed area again after a failed refresh", async () => {
  const size = 20;
  const read = (surfaceZ: number) => encodeMapTiles(
    { mapWidth: size, mapHeight: size, x0: 0, y0: 0, width: size, height: size },
    Array.from({ length: size * size }, (_, i) => makeTile(i % size, Math.floor(i / size), { surfaceZ })),
  );
  let reply = async () => read(112);
  const world = new WorldModel({ getMapTiles: () => reply() } as unknown as IpcClient);
  await world.getGrid();
  const revision = world.getRevision();

  const rect = { x0: 3, y0: 3, x1: 4, y1: 4 };
  const actor = { kind: "agent" as const, id: "vedal", name: "Vedal" };
  world.markDirty({ rects: [rect], attributed: [{ actor, rects: [rect] }] } as Parameters<WorldModel["markDirty"]>[0]);
  reply = async () => { throw new Error("request timed out"); };
  await assert.rejects(world.getGrid(), /timed out/);
  assert.ok(world.changedSince(revision, rect));

  reply = async () => read(128);
  assert.equal((await world.getGrid()).get(3, 3)!.surfaceZ, 128);
  assert.deepEqual(world.actorsSince(revision, rect).map((a) => a.id), ["vedal"]);
});

test("WorldModel.actorsSince attributes dirty regions to external actors and filters self", async () => {
  const width = 20;
  const height = 20;
  const tiles: TileSummary[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) tiles.push(makeTile(x, y));
  }
  const fullWire = encodeMapTiles({ mapWidth: width, mapHeight: height, x0: 0, y0: 0, width, height }, tiles);

  const listeners = new Set<(evt: IpcEvent) => void>();
  const fakeClient = {
    onEvent(cb: (evt: IpcEvent) => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async getMapTiles() {
      return fullWire;
    },
  } as unknown as IpcClient;

  const world = new WorldModel(fakeClient);
  world.attach();
  await world.getGrid();
  const baseRev = world.getRevision();

  const emit = (evt: IpcEvent) => {
    for (const l of listeners) l(evt);
  };

  emit({
    v: PROTOCOL_VERSION,
    type: "evt",
    event: "map_dirty",
    payload: {
      full: false,
      rects: [{ x0: 4, y0: 4, x1: 7, y1: 7 }],
      actors: [{ kind: "agent", id: "evil", name: "Evil" }],
      attributed: [{ actor: { kind: "agent", id: "evil", name: "Evil" }, full: false, rects: [{ x0: 4, y0: 4, x1: 7, y1: 7 }] }],
    },
  });

  emit({
    v: PROTOCOL_VERSION,
    type: "evt",
    event: "map_dirty",
    payload: {
      full: false,
      rects: [{ x0: 12, y0: 12, x1: 14, y1: 14 }],
      actors: [{ kind: "agent", id: "neuro", name: "Neuro" }],
      attributed: [{ actor: { kind: "agent", id: "neuro", name: "Neuro" }, full: false, rects: [{ x0: 12, y0: 12, x1: 14, y1: 14 }] }],
    },
  });

  assert.deepEqual(
    world.actorsSince(baseRev, { x0: 5, y0: 5, x1: 6, y1: 6 }, "neuro").map((a) => a.name),
    ["Evil"],
  );
  assert.deepEqual(world.actorsSince(baseRev, { x0: 12, y0: 12, x1: 13, y1: 13 }, "neuro"), []);

  // Survives incremental refresh and remains attributable against `baseRev`.
  await world.getGrid();
  assert.deepEqual(
    world.actorsSince(baseRev, { x0: 5, y0: 5, x1: 6, y1: 6 }, "neuro").map((a) => a.name),
    ["Evil"],
  );
  assert.deepEqual(world.actorsSince(world.getRevision(), { x0: 5, y0: 5, x1: 6, y1: 6 }, "neuro"), []);

  // Unbounded/full dirty event from human player attributes any rect.
  emit({
    v: PROTOCOL_VERSION,
    type: "evt",
    event: "map_dirty",
    payload: {
      full: true,
      rects: [],
      actors: [{ kind: "player", id: "1", name: "Human", playerId: 1 }],
      attributed: [{ actor: { kind: "player", id: "1", name: "Human", playerId: 1 }, full: true, rects: [] }],
    },
  });
  assert.deepEqual(
    world.actorsSince(baseRev, { x0: 15, y0: 15, x1: 16, y1: 16 }, "neuro").map((a) => a.name),
    ["Human"],
  );
  assert.deepEqual(
    world.actorsSince(baseRev, { x0: 5, y0: 5, x1: 6, y1: 6 }, "neuro").map((a) => a.name).sort(),
    ["Evil", "Human"],
  );
  world.dispose();
});

test("proposeSites skips tiles reserved by another agent and falls back only when all are contested", async () => {
  const width = 24;
  const height = 24;
  const tiles: TileSummary[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isPath = x === 10 && y >= 5 && y <= 18;
      tiles.push(
        makeTile(x, y, {
          hasPath: isPath,
          pathZ: isPath ? 112 : 0,
          pathEdges: isPath ? 0b1010 : 0,
          spans: isPath ? [{ kind: "path", baseZ: 112, clearanceZ: 144 }] : [],
        }),
      );
    }
  }
  const wire = encodeMapTiles({ mapWidth: width, mapHeight: height, x0: 0, y0: 0, width, height }, tiles);

  let reservations: SiteReservationInfo[] = [];
  const fakeClient = {
    onEvent: () => () => {},
    getMapTiles: async () => wire,
    getObjects: async ({ objectType }: { objectType: string }) => {
      if (objectType === "footpath_surface") {
        return { objects: [{ type: "footpath_surface", index: 0, identifier: "rct2.footpath_surface.tarmac", name: "Tarmac" }] };
      }
      if (objectType === "footpath_railings") {
        return { objects: [{ type: "footpath_railings", index: 0, identifier: "rct2.footpath_railings.wood", name: "Wood" }] };
      }
      return { objects: [] };
    },
    getTrackSegments: async () => [],
    queryBatch: async (calls: unknown[]) => ({ results: calls.map(() => ({ ok: true, cost: 0 })) }),
    listReservations: async () => ({ reservations }),
  } as unknown as IpcClient;

  const worldModel = new WorldModel(fakeClient);
  const worldView = makeStubWorld();
  const stage = new HeadlessStage();
  const ctx: LiveContext = {
    client: fakeClient,
    world: worldModel,
    stage,
    catalog: new EngineCatalog(fakeClient, "/nonexistent-tracks"),
    scenes: new SceneRunner(fakeClient, stage),
    agentId: "neuro",
    agentName: "Neuro",
  };

  const option = { number: 1, label: "Merry-Go-Round", rideItem: worldView.research.inventedRides[0]! };
  const baseline = await proposeSites(ctx, "gentle_ride", option, worldView);
  assert.equal(baseline.proposals.length >= 2, true);

  // Reserve the top-ranked proposal #1 as Evil; Neuro should omit #1's site in favor of remaining unreserved candidates.
  const top = baseline.proposals[0]!;
  reservations = [
    {
      reservationId: "menu:evil",
      agentId: "evil",
      agentName: "Evil",
      tiles: top.tiles,
      label: "Merry-Go-Round",
      expiresAt: Date.now() + 60_000,
    },
  ];
  assert.equal(overlapsReservedTiles(top.tiles, new Set(top.tiles.map((t) => tileKey(t.x, t.y)))), true);

  const avoided = await proposeSites(ctx, "gentle_ride", option, worldView);
  assert.equal(avoided.proposals.length >= 1, true);
  const topReservedKeys = new Set(top.tiles.map((t) => tileKey(t.x, t.y)));
  for (const p of avoided.proposals) {
    assert.equal(
      overlapsReservedTiles(p.tiles, topReservedKeys),
      false,
      "unreserved proposals must not overlap Evil's soft-reserved site",
    );
  }

  // If ALL candidates are reserved, it cleanly falls back rather than returning empty.
  const allTiles = new Map<string, { x: number; y: number }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) allTiles.set(tileKey(x, y), { x, y });
  }
  reservations = [
    {
      reservationId: "menu:evil",
      agentId: "evil",
      agentName: "Evil",
      tiles: [...allTiles.values()],
      expiresAt: Date.now() + 60_000,
    },
  ];
  const fallback = await proposeSites(ctx, "gentle_ride", option, worldView);
  assert.equal(fallback.proposals.length >= 1, true);
});

test("multi-agent SessionController + ConsoleServer handles independent toggles, nudges, scoreboard & focus", async () => {
  const srvNeuro = await MockNeuroServer.start();
  const srvEvil = await MockNeuroServer.start();
  const neuroClient = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srvNeuro.port}`, reconnectDelayMs: 50 });
  const evilClient = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srvEvil.port}`, reconnectDelayMs: 50 });

  const sharedWorld = makeStubWorld();
  sharedWorld.rides = [
    {
      id: 1,
      name: "Neuro Spin",
      type: 33,
      classification: "ride",
      status: "open",
      price: [20],
      excitement: 200,
      intensity: 100,
      nausea: 50,
      runningCost: 20,
      totalProfit: 1200,
      totalCustomers: 45,
      downtime: 0,
      owner: { kind: "agent", id: "neuro", name: "Neuro" },
      stations: [{ x: 320, y: 320, z: 112, hasEntrance: true, hasExit: true }],
    },
    {
      id: 2,
      name: "Evil Drop",
      type: 33,
      classification: "ride",
      status: "open",
      price: [30],
      excitement: 350,
      intensity: 220,
      nausea: 90,
      runningCost: 25,
      totalProfit: 2500,
      totalCustomers: 80,
      downtime: 0,
      owner: { kind: "agent", id: "evil", name: "Evil" },
      stations: [{ x: 640, y: 640, z: 112, hasEntrance: true, hasExit: true }],
    },
  ];

  const neuroEngine = new StubDirectorEngine();
  const evilEngine = new StubDirectorEngine();
  neuroEngine.world = sharedWorld;
  evilEngine.world = sharedWorld;

  const globalSettings = new SettingsStore();
  const neuroSettings = new SettingsStore({ chaosEnabled: false });
  const evilSettings = new SettingsStore({ chaosEnabled: false });

  const neuroDirector = new ParkDirector(neuroClient, neuroEngine, {
    settings: neuroSettings,
    agentId: "neuro",
    agentName: "Neuro",
    hudEnabled: false,
  });
  const evilDirector = new ParkDirector(evilClient, evilEngine, {
    settings: evilSettings,
    agentId: "evil",
    agentName: "Evil",
    hudEnabled: false,
  });

  let cameraFocus = "auto";
  const controller = new SessionController({
    director: neuroDirector,
    settings: globalSettings,
    neuro: neuroClient,
    agents: [
      { id: "neuro", name: "Neuro", accent: "#ff5ca8", director: neuroDirector, settings: neuroSettings, neuro: neuroClient },
      { id: "evil", name: "Evil", accent: "#a855f7", director: evilDirector, settings: evilSettings, neuro: evilClient },
    ],
    cameraFocus: {
      get: () => cameraFocus,
      set: (target) => {
        cameraFocus = target;
      },
    },
    getReservations: () => [
      { reservationId: "menu:evil", agentId: "evil", agentName: "Evil", tileCount: 9, label: "Twister", expiresInSec: 45 },
    ],
    getPlayers: () => [{ id: 1, name: "Vedal" }],
  });
  const server = new ConsoleServer({ host: "127.0.0.1", port: 0, controller });

  try {
    await Promise.all([neuroDirector.start(), evilDirector.start()]);
    await server.start();
    const baseUrl = server.getUrl();

    const snap = await (await fetch(`${baseUrl}api/state`)).json();
    assert.equal(snap.multiAgent, true);
    assert.equal(snap.agents.length, 2);
    assert.deepEqual(
      snap.agents.map((a: { id: string; ridesOwned: number; totalCustomers: number; totalProfitFormatted: string }) => ({
        id: a.id,
        ridesOwned: a.ridesOwned,
        totalCustomers: a.totalCustomers,
        totalProfitFormatted: a.totalProfitFormatted,
      })),
      [
        { id: "neuro", ridesOwned: 1, totalCustomers: 45, totalProfitFormatted: "$120" },
        { id: "evil", ridesOwned: 1, totalCustomers: 80, totalProfitFormatted: "$250" },
      ],
    );
    assert.equal(snap.rides[0].owner, "Neuro");
    assert.equal(snap.rides[1].owner, "Evil");
    assert.equal(snap.reservations.length, 1);
    assert.deepEqual(snap.players, [{ id: 1, name: "Vedal" }]);

    // Per-agent chaos toggle affects only Evil.
    await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "evil", chaosEnabled: true }),
    });
    assert.equal(neuroSettings.get().chaosEnabled, false);
    assert.equal(evilSettings.get().chaosEnabled, true);

    // Targeted nudge to Evil reaches Evil only; broadcast nudge reaches both.
    const evilIdx = srvEvil.frames.length;
    const neuroIdx = srvNeuro.frames.length;
    await fetch(`${baseUrl}api/nudge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "evil", message: "Raise prices!" }),
    });
    await srvEvil.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Raise prices"), evilIdx);
    assert.equal(
      srvNeuro.frames.slice(neuroIdx).some((f) => f.command === "context" && String(f.data?.message).includes("Raise prices")),
      false,
    );

    await fetch(`${baseUrl}api/nudge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "all", message: "Build coasters!" }),
    });
    await srvNeuro.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Build coasters"), neuroIdx);
    await srvEvil.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Build coasters"), evilIdx);

    // Override focus_agent locks spotlight onto Evil and pans to Evil's ride.
    const focusRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "focus_agent", agentId: "evil" }),
    });
    assert.equal(focusRes.status, 200);
    assert.equal(cameraFocus, "evil");
    assert.deepEqual(evilEngine.cameraFocuses.at(-1), { targetType: "ride", targetId: 2 });

    const snapEvilFocus = await (await fetch(`${baseUrl}api/state`)).json();
    assert.equal(snapEvilFocus.cameraFocus, "evil");
    assert.equal(snapEvilFocus.spotlightAgentId, "evil");
    assert.equal(snapEvilFocus.agents.find((a: { id: string }) => a.id === "evil")?.hasSpotlight, true);
    assert.equal(snapEvilFocus.agents.find((a: { id: string }) => a.id === "neuro")?.hasSpotlight, false);

    // Override cycle_spotlight swaps spotlight from Evil -> Neuro.
    const cycleRes = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "cycle_spotlight" }),
    });
    assert.equal(cycleRes.status, 200);
    assert.equal(cameraFocus, "neuro");
    assert.deepEqual(neuroEngine.cameraFocuses.at(-1), { targetType: "ride", targetId: 1 });

    // POST /api/spotlight swaps Neuro -> Evil, then returns to "auto".
    const spotNext = await (
      await fetch(`${baseUrl}api/spotlight`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: "next" }),
      })
    ).json();
    assert.equal(spotNext.ok, true);
    assert.equal(spotNext.cameraFocus, "evil");
    assert.equal(spotNext.spotlightAgentId, "evil");

    const spotAuto = await (
      await fetch(`${baseUrl}api/spotlight`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: "auto" }),
      })
    ).json();
    assert.equal(spotAuto.ok, true);
    assert.equal(spotAuto.cameraFocus, "auto");

    // Evil enters PLACEMENT_MODE and cancel_build with agentId cancels only Evil.
    const evilBuildIdx = srvEvil.frames.length;
    srvEvil.sendAction("e1", "start_build", { category: "gentle_ride", item_number: 1 });
    await srvEvil.waitForFrame((f) => f.command === "actions/force", evilBuildIdx);
    assert.equal(evilDirector.getMode(), "PLACEMENT_MODE");
    assert.equal(neuroDirector.getMode(), "PARK_DIRECTOR");

    const cancelEvil = await fetch(`${baseUrl}api/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "cancel_build", agentId: "evil" }),
    });
    assert.equal(cancelEvil.status, 200);
    assert.equal(evilDirector.getMode(), "PARK_DIRECTOR");
  } finally {
    controller.dispose();
    await server.close();
    neuroDirector.stop();
    evilDirector.stop();
    neuroClient.close();
    evilClient.close();
    await srvNeuro.close();
    await srvEvil.close();
  }
});

test("live headless OpenRCT2 plugin tracks multi-client attribution, ride owners, and auto-released reservations", async () => {
  const config = loadConfig();
  const launcher = new OpenRct2Launcher(config);
  const ipcPort = 19869;
  const hostPort = 11910;
  const neuro = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  const evil = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  const neuroDirtyEvents: Array<Extract<IpcEvent, { event: "map_dirty" }>["payload"]> = [];

  try {
    launcher.start({
      headless: true,
      userDataPath: path.resolve(config.rootDir, "run/test-multiplayer-plugin-user"),
      ipcPort,
      hostPort,
    });
    await neuro.connect();
    await evil.connect();

    const ping = await neuro.ping();
    assert.equal(ping.protocolVersion, PROTOCOL_VERSION);

    const regN = await neuro.registerAgent({ agentId: "neuro", agentName: "Neuro" });
    assert.equal(regN.agentId, "neuro");
    const regE = await evil.registerAgent({ agentId: "evil", agentName: "Evil" });
    assert.equal(regE.connectedAgents.length, 2);

    neuro.onEvent((evt) => {
      if (evt.event === "map_dirty") neuroDirtyEvents.push(evt.payload);
    });

    // Soft reservations: conflict detection, excludeSelf filtering, and disconnect cleanup.
    const rNeuro = await neuro.reserveSite({
      reservationId: "menu:neuro",
      tiles: [
        { x: 20, y: 20 },
        { x: 21, y: 20 },
      ],
      label: "Carousel",
      ttlMs: 30_000,
    });
    assert.equal(rNeuro.conflicts.length, 0);

    const evilList = await evil.listReservations(true);
    assert.equal(evilList.reservations.length, 1);
    assert.equal(evilList.reservations[0]!.agentId, "neuro");

    const neuroSelfFiltered = await neuro.listReservations(true);
    assert.equal(neuroSelfFiltered.reservations.length, 0);

    const rEvil = await evil.reserveSite({
      reservationId: "menu:evil",
      tiles: [{ x: 20, y: 20 }],
      label: "Twist",
    });
    assert.equal(rEvil.conflicts.length, 1);
    assert.equal(rEvil.conflicts[0]!.agentId, "neuro");

    // Disconnecting Evil cleans up Evil's reservation automatically.
    evil.close();
    await new Promise((r) => setTimeout(r, 150));
    const afterDisconnect = await neuro.listReservations(false);
    assert.equal(afterDisconnect.reservations.some((r) => r.agentId === "evil"), false);
    assert.equal(afterDisconnect.reservations.some((r) => r.agentId === "neuro"), true);
    await neuro.releaseSite("menu:neuro");

    // Reconnect Evil, execute a map edit + ridecreate, verify dirty actor attribution and ride owner.
    const evil2 = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
    try {
      await evil2.connect();
      await evil2.registerAgent({ agentId: "evil", agentName: "Evil" });
      neuroDirtyEvents.length = 0;

      const objects = await evil2.getObjects("ride");
      const rideObj = objects.objects.find((o) => (o.rideTypes?.length ?? 0) > 0);
      assert.ok(rideObj, "expected a loaded ride object");

      const created = await evil2.executeBatch([
        {
          action: "ridecreate",
          args: {
            rideType: rideObj.rideTypes![0]!,
            rideObject: rideObj.index,
            entranceObject: 0,
            colour1: 0,
            colour2: 0,
            inspectionInterval: 2,
          },
        },
        {
          action: "landraise",
          args: {
            x: tileToWorld(45),
            y: tileToWorld(45),
            x1: tileToWorld(45),
            y1: tileToWorld(45),
            x2: tileToWorld(46),
            y2: tileToWorld(46),
            selectionType: 0,
          },
        },
      ]);
      const createdRideId = created.results[0]?.data?.ride;
      assert.equal(created.results[0]?.ok, true);
      assert.equal(typeof createdRideId, "number");

      // Wait briefly if needed for tick flush, then verify Evil attribution on map_dirty + getRides().
      await new Promise((r) => setTimeout(r, 120));
      const evilDirty = neuroDirtyEvents.some((p) => p.actors?.some((a) => a.id === "evil" && a.name === "Evil"));
      assert.equal(evilDirty, true, "expected Neuro's map_dirty stream to attribute Evil's action");

      const rides = await neuro.getRides();
      const owned = rides.find((r) => r.id === createdRideId);
      assert.deepEqual(owned?.owner, { kind: "agent", id: "evil", name: "Evil" });
    } finally {
      evil2.close();
    }
  } finally {
    neuro.close();
    evil.close();
    await launcher.stop();
  }
});

test("live Twin-Neuro (Neuro vs. Evil) multi-agent session builds concurrently with distinct ride owners", async () => {
  const neuroMock = new MockDirector({ port: 0, thinkMs: 50, stepIntervalMs: 120, loop: true });
  const evilMock = new MockDirector({ port: 0, thinkMs: 70, stepIntervalMs: 150, loop: true });
  await Promise.all([neuroMock.start(), evilMock.start()]);

  const config = loadConfig();
  const session = createMultiAgentSession({
    config,
    headless: true,
    ipcRequestTimeoutMs: 20_000,
    refreshIntervalMs: 400,
    launch: {
      userDataPath: path.resolve(config.rootDir, "run/test-multiplayer-versus-user"),
      ipcPort: 19870,
      hostPort: 11911,
    },
    agents: [
      { id: "neuro", name: "Neuro", neuroWsUrl: neuroMock.getWsUrl() },
      { id: "evil", name: "Evil", neuroWsUrl: evilMock.getWsUrl() },
    ],
  });

  try {
    await session.connect();
    await session.startDirector({ waitForNeuro: true });

    const deadline = Date.now() + 30_000;
    let snap = session.controller.getStateSnapshot();
    while (Date.now() < deadline) {
      snap = session.controller.getStateSnapshot();
      if (snap.agents.every((a) => a.ridesOwned >= 1)) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    assert.equal(snap.multiAgent, true);
    assert.equal(snap.agents.every((a) => a.connected), true);
    assert.equal(snap.agents.every((a) => a.ridesOwned >= 1), true, `expected both agents to own >=1 ride, got ${JSON.stringify(snap.agents)}`);

    const neuroStats = neuroMock.getStats();
    const evilStats = evilMock.getStats();
    assert.equal(neuroStats.actionsRejected, 0, `Neuro had rejected actions: ${neuroStats.lastError ?? ""}`);
    assert.equal(evilStats.actionsRejected, 0, `Evil had rejected actions: ${evilStats.lastError ?? ""}`);

    const owners = new Set(snap.rides.map((r) => r.ownerId).filter(Boolean));
    assert.equal(owners.has("neuro"), true);
    assert.equal(owners.has("evil"), true);
  } finally {
    await session.close();
    await Promise.all([neuroMock.close(), evilMock.close()]);
  }
});

test("ScopedStage immediately transfers shared stage spotlight when cameraFocus switches between agents", async () => {
  let focus = "neuro";
  let holder: string | null = null;
  let depth = 0;

  const lease: SpotlightLease = {
    getFocus: () => focus,
    getHolder: () => holder,
    acquire: (agentId: string) => {
      if (holder === null || focus === agentId) {
        holder = agentId;
        depth = 1;
      } else if (holder === agentId) {
        depth++;
      } else {
        return () => {};
      }
      return () => {
        if (holder === agentId) {
          depth = Math.max(0, depth - 1);
          if (depth === 0) holder = null;
        }
      };
    },
  };

  const sharedCalls: string[] = [];
  const directCalls: string[] = [];
  const sharedStage = {
    instant: false,
    focus: async () => {},
    setHighlight: async () => {},
    presentBuildStep: async () => {},
    performActions: async (calls: Array<{ action: string }>) => {
      sharedCalls.push(...calls.map((c) => c.action));
      return { results: calls.map(() => ({ ok: true, error: 0, cost: 0 })), completedCount: calls.length };
    },
    hold: () => () => {},
    canAutoPan: () => true,
    canIdle: () => true,
  } as unknown as Stage;

  const fakeIpc = {
    executeBatch: async (calls: Array<{ action: string }>) => {
      directCalls.push(...calls.map((c) => c.action));
      return { results: calls.map(() => ({ ok: true, error: 0, cost: 0 })), completedCount: calls.length };
    },
  } as unknown as IpcClient;

  const neuroStage = new ScopedStage({ agentId: "neuro", sharedStage, ipc: fakeIpc, lease });
  const evilStage = new ScopedStage({ agentId: "evil", sharedStage, ipc: fakeIpc, lease });

  // While spotlight is locked on Neuro, Neuro drives the shared stage and Evil batches directly.
  const releaseNeuro = neuroStage.hold("build", "scripted");
  assert.equal(neuroStage.instant, false);
  assert.equal(evilStage.instant, true);

  await neuroStage.performActions([{ action: "ridesetprice", args: {} }], false);
  await evilStage.performActions([{ action: "staffhire", args: {} }], false);
  assert.deepEqual(sharedCalls, ["ridesetprice"]);
  assert.deepEqual(directCalls, ["staffhire"]);

  // Switching focus to Evil immediately transfers spotlight to Evil even before Neuro releases.
  focus = "evil";
  assert.equal(neuroStage.instant, true);
  assert.equal(evilStage.instant, false);

  const releaseEvil = evilStage.hold("build", "scripted");
  await evilStage.performActions([{ action: "parkmarketing", args: {} }], false);
  await neuroStage.performActions([{ action: "loan", args: {} }], false);
  assert.deepEqual(sharedCalls, ["ridesetprice", "parkmarketing"]);
  assert.deepEqual(directCalls, ["staffhire", "loan"]);

  releaseNeuro();
  releaseEvil();
});
