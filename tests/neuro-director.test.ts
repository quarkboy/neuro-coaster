import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { describeEngineError } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { ACTION_HANDLERS } from "../packages/orchestrator/src/director/action-handlers.ts";
import type {
  ActionExecutionFeedback,
  CommitSiteOptions,
  PlacementMenu,
  SiteProposal,
} from "../packages/orchestrator/src/director/engine.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { formatInspectReport } from "../packages/orchestrator/src/director/presenter.ts";
import { ACTION_CANCEL_BUILD, getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { validateArgs } from "../packages/orchestrator/src/director/validate.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import { SettingsStore } from "../packages/orchestrator/src/session/settings.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeStubWorld } from "./helpers/stub-engine.ts";

test("ParkDirector registers PARK_DIRECTOR, enforces chaos toggle, and executes inspect_park", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore({ chaosEnabled: false }) });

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
  const engine = new StubDirectorEngine();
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
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Camera moved"), idx);
    assert.deepEqual(engine.previews, [2]);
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
    assert.deepEqual(engine.commits, [
      { item: "Merry-Go-Round", choice: 1, name: "Neuro Go Round", priceTenths: 25 },
    ]);
    assert.equal(engine.placementsEnded, 1, "closing the menu must clear its stage state");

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
  const engine = new StubDirectorEngine();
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
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 120, crisisCooldownMs: 5000 });

  try {
    await director.start();
    const idx = srv.frames.length;
    engine.world = makeStubWorld("rain");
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
  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: `ws://127.0.0.1:${srv.port}`,
    launch: { userDataPath: testUserDir, ipcPort, hostPort },
    ipcRequestTimeoutMs: 15_000,
  });
  const { ipc, director } = session;

  try {
    await session.connect();
    await session.startDirector();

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
    await session.close();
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

  class DelayedBuildEngine extends StubDirectorEngine {
    override async commitSite(
      menu: PlacementMenu,
      proposal: SiteProposal,
      opts: CommitSiteOptions,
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

    override async focusCamera(opts: { targetType: string; targetId?: number }): Promise<ActionExecutionFeedback> {
      events.push(commitDone ? "focus_after_commit" : "focus_mid_commit");
      return super.focusCamera(opts);
    }
  }

  const engine = new DelayedBuildEngine();
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");

    let idx = srv.frames.length;
    srv.sendAction("b1", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const menuId = director.getActiveMenu()!.menuId;

    idx = srv.frames.length;
    srv.sendAction("b2", "choose_site", { menu_id: menuId, choice: 1, name: "Slow Coaster" });
    await commitStarted;

    assert.equal(director.isBuildingRide(), true);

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

test("formatInspectReport uses sales/visitors labels for stalls/facilities and describeEngineError skips blanks", () => {
  const world = makeStubWorld();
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
    describeEngineError([
      { ok: false, error: 2, errorTitle: "Can't change park entry fee", errorMessage: "", cost: 0 },
    ]),
    "Can't change park entry fee",
  );
  assert.equal(describeEngineError([{ ok: false, error: 7, cost: 0 }]), "error 7");
});

test("every registered action has a handler, and arguments are validated against its schema", () => {
  const handled = new Set(ACTION_HANDLERS.map((h) => h.def.name));
  for (const def of getStableActions({ chaosEnabled: true })) {
    assert.equal(handled.has(def.name), true, `no handler for ${def.name}`);
  }

  const schema = (name: string) => ACTION_HANDLERS.find((h) => h.def.name === name)!.def.schema;
  const check = (name: string, args: unknown) => validateArgs(schema(name), args);

  assert.deepEqual(check("choose_site", { menu_id: 3, choice: 1, name: "  Loopy  ", price_dollars: 2.5 }), {
    ok: true,
    args: { menu_id: 3, choice: 1, name: "Loopy", price_dollars: 2.5 },
  });
  assert.equal(check("choose_site", { menu_id: 3 }).ok, false, "missing required choice");
  assert.equal(check("choose_site", { menu_id: 3, choice: 1.5 }).ok, false, "non-integer choice");
  assert.equal(check("choose_site", { menu_id: 3, choice: 1, price_dollars: 500 }).ok, false, "price over maximum");
  assert.equal(check("choose_site", { menu_id: 3, choice: 1, name: "   " }).ok, false, "blank name");
  assert.equal(check("manage_staff", { action: "promote" }).ok, false, "value outside enum");
  assert.equal(check("update_ride", { ride_id: 1, colour: "red" }).ok, false, "unknown argument");
  assert.equal(check("inspect_park", "rides").ok, false, "non-object arguments");
  assert.deepEqual(check("cancel_build", {}), { ok: true, args: {} });
});

test("ParkDirector answers at once, runs accepted actions in order, and refuses a second menu", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });

  let releaseScan!: () => void;
  const scanGate = new Promise<void>((res) => {
    releaseScan = res;
  });
  class SlowScanEngine extends StubDirectorEngine {
    override async proposeSites(
      ...args: Parameters<StubDirectorEngine["proposeSites"]>
    ): Promise<{ itemName: string; proposals: SiteProposal[] }> {
      await scanGate;
      return super.proposeSites(...args);
    }
  }
  const engine = new SlowScanEngine();
  const director = new ParkDirector(neuro, engine, { maxPendingActions: 3 });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const idx = srv.frames.length;
    const result = (id: string) =>
      srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === id, idx);

    // The site scan is slow; everything sent meanwhile must still be answered immediately.
    srv.sendAction("q1", "start_build", { category: "gentle_ride", item_number: 1 });
    srv.sendAction("q2", "manage_staff", { action: "hire_mechanic" });
    srv.sendAction("q3", "start_build", { category: "gentle_ride", item_number: 1 });
    srv.sendAction("q4", "inspect_park", { topic: "rides" });
    srv.sendAction("q5", "update_ride", { ride_id: 1 });

    assert.equal((await result("q1")).data?.success, true);
    assert.equal((await result("q2")).data?.success, true);
    assert.equal((await result("q3")).data?.success, true);
    const overflow = await result("q4");
    assert.equal(overflow.data?.success, false, "fourth pending action is refused");
    assert.equal(String(overflow.data?.message).includes("still in progress"), true);
    assert.equal((await result("q5")).data?.success, false, "update_ride with nothing to change");
    assert.deepEqual(engine.staffActions, [], "nothing runs ahead of the action before it");

    releaseScan();
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    await director.idle();
    assert.deepEqual(engine.staffActions, ["hire_mechanic"]);
    assert.equal(director.getActiveMenu()?.menuId, 1, "the queued second start_build did not open another menu");
    const skipped = srv.frames
      .slice(idx)
      .find((f) => f.command === "context" && String(f.data?.message).includes("Skipped start_build"));
    assert.ok(skipped, "Neuro is told the second start_build was skipped");
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});
