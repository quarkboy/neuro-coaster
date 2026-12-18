import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AdCampaignType,
  PROTOCOL_VERSION,
  RideStatus,
  RideType,
  describeEngineError,
  tileToWorld,
  type EngineActionCall,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { ACTION_HANDLERS } from "../packages/orchestrator/src/director/action-handlers.ts";
import type {
  ActionExecutionFeedback,
  CommitSiteOptions,
  PlacementMenu,
  SiteProposal,
} from "../packages/orchestrator/src/director/engine.ts";
import { SceneRunner, type LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import * as liveManagement from "../packages/orchestrator/src/director/live/management.ts";
import { EngineCatalog } from "../packages/orchestrator/src/director/live/catalog.ts";
import { listBuildCatalog } from "../packages/orchestrator/src/director/live/proposals.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { formatBuildCatalog, formatInspectReport, formatParkBrief } from "../packages/orchestrator/src/director/presenter.ts";
import { ACTION_CANCEL_BUILD, getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { validateArgs } from "../packages/orchestrator/src/director/validate.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { isFacilityRideType } from "../packages/orchestrator/src/solver/flat-rides.ts";

import { withLiveDirector } from "./helpers/live-session.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { StubDirectorEngine, makeRainWorld, makeStubWorld } from "./helpers/stub-engine.ts";
import { needsGame } from "./helpers/needs-game.ts";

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
    const again = await srv.waitForFrame(f => f.command === "actions/force", idx);
    assert.deepEqual(again.data, force.data);
    assert.equal(srv.frames.slice(idx).filter(f => f.command === "actions/force").length, 1);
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
    const expectedStableNames = ACTION_HANDLERS.filter(h => h.def.name !== "guest_action" &&
      (h.modes.includes("PARK_DIRECTOR") || h.modes.includes("PLACEMENT_MODE"))).map(h => h.def.name).sort();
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
    engine.world = makeRainWorld();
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
    await srv.waitForReady(idx);
    assert.deepEqual(engine.crisisResolutions, [{ kind: "rain", choice: 1 }]);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("E2E live Crazy Castle: mock Neuro WS server drives ParkDirector to build a ride and hire staff", needsGame(), async () => {
  const game = {
    userDir: "run/test-director-e2e",
    ipcPort: 19855,
    hostPort: 11901,
    ipcRequestTimeoutMs: 15_000,
  };
  try {
    await withLiveDirector(game, async ({ session, srv }) => {
      const { ipc, director } = session;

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

      await srv.waitForReady(idx);

      // 3. Hire a handyman
      idx = srv.frames.length;
      srv.sendAction("e2e-4", "manage_staff", { action: "hire_handyman" });
      await srv.waitForFrame(
        (f) => f.command === "context" && String(f.data?.message).includes("Handyman"),
        idx,
      );

      await srv.waitForReady(idx);

      const [rides, staff] = await Promise.all([ipc.getRides(), ipc.getStaff()]);
      const builtRide = rides.find((r) => r.name === "Neuro Carousel");
      assert.ok(builtRide, "Expected Neuro Carousel in live OpenRCT2 rides");
      assert.equal(builtRide.status, "open");
      assert.equal(builtRide.stations[0]?.hasEntrance, true);
      assert.equal(builtRide.stations[0]?.hasExit, true);
      assert.equal(staff.some((s) => s.staffType === "handyman"), true);

      // 4. Facilities category lists and builds facilities cleanly (separate from shop_stall)
      const facCatalog = await session.engine.listBuildCatalog(
        "facilities",
        session.director.getWorldView()!,
      );
      assert.ok(facCatalog.length > 0, "Expected facilities catalog on Crazy Castle");
      assert.ok(
        facCatalog.every((o) => o.rideItem && isFacilityRideType(o.rideItem.rideType)),
        "facilities catalog must only include facility ride types",
      );
      const stallCatalog = await session.engine.listBuildCatalog(
        "shop_stall",
        session.director.getWorldView()!,
      );
      assert.ok(
        stallCatalog.every((o) => o.rideItem && !isFacilityRideType(o.rideItem.rideType)),
        "shop_stall catalog must exclude facilities",
      );

      // 5. Hire mechanic pinned to zone #1, and start ride_voucher ad campaign for Neuro Carousel
      const zoneId = session.director.getWorldView()!.analysis.zones[0]!.id;
      idx = srv.frames.length;
      srv.sendAction("e2e-5", "manage_staff", { action: "hire_mechanic", zone_id: zoneId });
      const hireCtx = await srv.waitForFrame(
        (f) => f.command === "context" && String(f.data?.message).includes("patrolling"),
        idx,
      );
      assert.equal(String(hireCtx.data?.message).includes("Mechanic"), true);
      await srv.waitForReady(idx);

      idx = srv.frames.length;
      srv.sendAction("e2e-6", "manage_finances", {
        ad_campaign: "ride_voucher",
        ride_id: builtRide.id,
      });
      const adCtx = await srv.waitForFrame(
        (f) => f.command === "context" && String(f.data?.message).includes("finances/campaigns"),
        idx,
      );
      assert.equal(String(adCtx.data?.message).includes("Updated park finances"), true);
    });
  } finally {
    fs.rmSync(path.resolve(loadConfig().rootDir, game.userDir), { recursive: true, force: true });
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

    srv.sendAction("report", "inspect_park", { topic: "staff" });
    await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Staff ("), idx);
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
  assert.deepEqual(check("choose_site", { menu_id: "3", choice: "1.0", name: "007", price_dollars: "2.50" }),
    { ok: true, args: { menu_id: 3, choice: 1, name: "007", price_dollars: 2.5 } });
  for (const choice of [" ", "1.1", "1abc", "1e2", "0x1", "1.00000000000000001"]) {
    assert.equal(check("choose_site", { menu_id: 3, choice }).ok, false, choice);
  }
  const bool = { type: "object" as const, properties: { open: { type: "boolean" } } };
  assert.deepEqual(validateArgs(bool, { open: " False " }), { ok: true, args: { open: false } });
  assert.equal(validateArgs(bool, { open: "nope" }).ok, false);
  assert.equal(check("update_ride", { ride_id: 1, colour: "red" }).ok, false, "unknown argument");
  assert.equal(check("inspect_park", "rides").ok, false, "non-object arguments");
  assert.deepEqual(check("cancel_build", {}), { ok: true, args: {} });
});

test("formatParkBrief lists full capabilities & scenery styles, and scenery style enum enforces scenario styles", async () => {
  const world = makeStubWorld();
  world.availableSceneryStyles = ["auto", "trees", "medieval"];
  const brief = formatParkBrief(world);
  for (const token of [
    "facilities",
    "custom_coaster",
    "hire_handyman with count",
    "transport_ride",
    "color_theme",
    "zone_id",
    "ride_voucher",
    "furnish_area",
    "decorate_area",
    "terraform_zone",
    "Scenery styles: auto, trees, medieval",
  ]) {
    assert.equal(brief.includes(token), true, `Brief missing "${token}"`);
  }
  assert.match(formatBuildCatalog("custom_coaster", [{ number: 1, label: "Coaster" }]), /sync_with_ride_id/);
  assert.equal(formatInspectReport("zones", world).includes("Available scenery styles: auto, trees, medieval"), true);

  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  engine.world = world;
  const director = new ParkDirector(neuro, engine);

  try {
    await director.start();
    const reg = await srv.waitForFrame((f) => f.command === "actions/register");
    const decorateDef = ((reg.data?.actions ?? []) as Array<{ name: string; schema?: { properties?: { style?: { enum?: string[] } } } }>).find(
      (a) => a.name === "decorate_area",
    );
    assert.deepEqual(decorateDef?.schema?.properties?.style?.enum, ["auto", "trees", "medieval"]);

    const idx = srv.frames.length;
    srv.sendAction("dec-bad", "decorate_area", { target_type: "entrance", style: "sci_fi", density: "light" });
    const badRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "dec-bad", idx);
    assert.equal(badRes.data?.success, false);
    assert.equal(String(badRes.data?.message).includes("medieval"), true);

    srv.sendAction("dec-ok", "decorate_area", { target_type: "entrance", style: "medieval", density: "light" });
    const okRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "dec-ok", idx);
    assert.equal(okRes.data?.success, true);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("ParkDirector refreshes after sent tokens, resets on reconnect and ignores game speed", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 40 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { briefRefreshTokens: 1000 });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Park: Mock Park"));

    // Wait until the socket has actually dropped before queueing offline context.
    const dropIdx = srv.frames.length;
    srv.dropAllClients();
    for (let i = 0; i < 50 && neuro.isConnected(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(neuro.isConnected(), false);
    const beforeDrop = director.getTokenUsage();
    neuro.sendContext("Work completed during drop.", true);
    assert.deepEqual(director.getTokenUsage(), beforeDrop);

    await srv.waitForFrame((f) => f.command === "startup", dropIdx);
    const queued = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message) === "Work completed during drop.",
      dropIdx,
    );
    assert.equal(queued.command, "context");
    const reconBrief = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Park: Mock Park") && f.data?.silent === false,
      dropIdx,
    );
    assert.equal(reconBrief.command, "context");
    assert.match(String(reconBrief.data?.message), /Controls: start_build/);

    // `onNeuroReconnected` runs `refreshWorldSafe()` asynchronously after startup, so let it settle.
    await director.idle();

    const connected = director.getTokenUsage();
    assert.equal(connected.sinceBrief, 0);
    assert.equal(connected.sent.registrations, 2);
    assert.equal(connected.sent.schemas, connected.catalog.schemas * 2);
    assert.equal(connected.sent.descriptions, connected.catalog.descriptions * 2);
    assert.ok(connected.sent.contexts > beforeDrop.sent.contexts);
    // Simulate an accelerated month without sending any new park information.
    const dayIdx = srv.frames.length;
    for (let d = 1; d <= 28; d++) {
      await director.handlePluginEvent({
        v: PROTOCOL_VERSION,
        type: "evt",
        event: "day_changed",
        payload: { year: 1, month: 0, day: d },
      });
    }
    const spent = director.getTokenUsage().sinceBrief;
    assert.ok(spent < 999);
    neuro.sendContext("a".repeat((999 - spent) * 4));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(director.getTokenUsage().sinceBrief, 999);
    assert.equal(srv.frames.slice(dayIdx).some(f => String(f.data?.message).includes("Park: Mock Park")), false);
    neuro.sendContext("abcd");
    const periodic = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Park: Mock Park") && f.data?.silent === true,
      dayIdx,
    );
    assert.equal(periodic.command, "context");
    assert.doesNotMatch(String(periodic.data?.message), /Controls:|Park ops:|Scenery styles:/);
    assert.equal(director.getTokenUsage().sinceBrief, 0);
    assert.equal(director.getTokenUsage().sent.registrations, 2);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("An unanswered crisis clears cleanly when superseded by another mode force", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 60, crisisCooldownMs: 0 });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");

    let idx = srv.frames.length;
    engine.world = makeRainWorld();
    await director.checkWorldTriggers();
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && (f.data?.action_names as string[])?.[0] === "resolve_event",
      idx,
    );
    assert.ok(director.getActiveCrisis(), "crisis should be active");

    // Neuro ignores resolve_event and enters PLACEMENT_MODE via start_build.
    idx = srv.frames.length;
    const eventId = director.getActiveCrisis()!.eventId;
    srv.sendAction("sup-1", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "sup-1", idx);
    await director.idle();
    // The local timeout was cancelled, but the SDK still has the original prompt.
    srv.sendAction("late", "resolve_event", { event_id: eventId, choice: 1 });
    const late = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "late", idx);
    assert.equal(late.data?.success, true);
    assert.match(String(late.data?.message), /expired/);
    assert.equal(srv.frames.slice(idx, srv.frames.indexOf(late)).some(f => f.command === "actions/force"), false);
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && (f.data?.action_names as string[])?.includes("choose_site"),
      idx,
    );
    assert.equal(director.getActiveCrisis(), null, "activeCrisis must clear when entering PLACEMENT_MODE");

    // Even past original crisisTimeoutMs, default resolution does not run.
    await new Promise((r) => setTimeout(r, 90));
    assert.deepEqual(engine.crisisResolutions, []);

    // Cancel placement, wait for it to return to PARK_DIRECTOR, then verify another event can be raised cleanly.
    const cancelIdx = srv.frames.length;
    srv.sendAction("sup-2", "cancel_build", {});
    await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "sup-2", cancelIdx);
    await director.idle();
    await director.handlePluginEvent({
      v: PROTOCOL_VERSION,
      type: "evt",
      event: "ride_breakdown",
      payload: { rideId: 1, breakdownReason: "brakes" },
    });
    assert.equal(director.getActiveCrisis()?.kind, "ride_breakdown");
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Proactive transport prompt triggers on tired guests/far zone and opens transport placement on choice 1", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const world = makeStubWorld();
  world.research.inventedRides.push({
    category: "transport",
    rideType: 6,
    objectIndex: 1,
    identifier: "MONO",
    name: "Monorail",
  });
  world.guests.totalInPark = 40;
  world.guests.tiredCount = 15;
  engine.world = world;
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 5000, crisisCooldownMs: 60_000 });

  try {
    await director.start();
    await director.checkWorldTriggers();
    assert.equal(director.getActiveCrisis(), null, "fatigue alone does not justify transport");
    world.rides.push({ ...world.rides[0], id: 2 });
    world.analysis.zones.push({ ...world.analysis.zones[0], id: 2, name: "Hill", centerX: 62,
      trafficScore: 1, rideIds: [] });
    await director.checkWorldTriggers();
    assert.equal(director.getActiveCrisis(), null, "empty land is not a transport destination");
    world.analysis.zones[1]!.rideIds.push(2);
    let idx = srv.frames.length;
    await director.checkWorldTriggers();
    const force = await srv.waitForFrame(
      (f) => f.command === "actions/force" && (f.data?.action_names as string[])?.[0] === "resolve_event",
      idx,
    );
    const eventId = director.getActiveCrisis()!.eventId;
    assert.equal(director.getActiveCrisis()?.kind, "transport_opportunity");
    assert.equal(String(force.data?.state).includes("low energy"), true);

    idx = srv.frames.length;
    srv.sendAction("tr-1", "resolve_event", { event_id: eventId, choice: 1 });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && (f.data?.action_names as string[])?.includes("choose_site"),
      idx,
    );
    assert.equal(director.getMode(), "PLACEMENT_MODE");
    assert.equal(director.getActiveMenu()?.category, "transport_ride");
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Action handlers validate facilities, manage_staff.zone_id, manage_finances.ride_voucher, and guest_action.move_to_zone", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore({ chaosEnabled: true }) });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const idx = srv.frames.length;

    // manage_staff with zone_id succeeds on hire and rejects on fire
    srv.sendAction("s-bad", "manage_staff", { action: "fire", staff_id: 1, zone_id: 1 });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "s-bad", idx)).data?.success,
      false,
    );
    srv.sendAction("s-ok", "manage_staff", { action: "hire_handyman", zone_id: 1 });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "s-ok", idx)).data?.success,
      true,
    );

    // Only targeted campaigns consume ride_id, including the real ride #0.
    srv.sendAction("m-miss", "manage_finances", { ad_campaign: "ride_voucher" });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "m-miss", idx)).data?.success,
      false,
    );
    srv.sendAction("m-unk", "manage_finances", { ad_campaign: "ride_voucher", ride_id: 999 });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "m-unk", idx)).data?.success,
      false,
    );
    for (const [id, args] of Object.entries({
      "m-extra": { ad_campaign: "park_ads", ride_id: 0 },
      "m-bad-extra": { ad_campaign: " PARK_ADS ", ride_id: "n/a", campaign_weeks: "4" },
    })) {
      srv.sendAction(id, "manage_finances", args);
      const result = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, idx);
      assert.equal(result.data?.success, true);
      assert.doesNotMatch(String(result.data?.message), /ride_id/);
      await director.idle();
      assert.equal(engine.financeCalls.at(-1)?.rideId, undefined);
      assert.equal(engine.financeCalls.at(-1)?.adCampaign, "park_ads");
    }
    assert.equal(engine.financeCalls.length, 2);
    for (const [id, args] of Object.entries({
      "missing-target": { ad_campaign: "ride_ads" },
      "missing-stall": { ad_campaign: "food_voucher" },
      "missing-campaign": { campaign_weeks: 4 },
      "long-campaign": { ad_campaign: "park_ads", campaign_weeks: 7 },
      "invalid-funding": { research_funding: 4 },
    })) {
      srv.sendAction(id, "manage_finances", args);
      assert.equal((await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, idx)).data?.success, false);
    }
    srv.sendAction("m-ok", "manage_finances", { ad_campaign: "ride_voucher", ride_id: 1 });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "m-ok", idx)).data?.success,
      true,
    );

    // guest_action move_to_zone requires zone_id
    srv.sendAction("g-miss", "guest_action", { guest_id: 10, action: "move_to_zone" });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "g-miss", idx)).data?.success,
      false,
    );
    srv.sendAction("g-ok", "guest_action", { guest_id: 10, action: "move_to_zone", zone_id: 1 });
    assert.equal(
      (await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "g-ok", idx)).data?.success,
      true,
    );

    await director.idle();
    assert.deepEqual(engine.staffCalls.at(-1), { action: "hire_handyman", staffId: undefined, zoneId: 1 });
    assert.deepEqual(engine.financeCalls.at(-1), {
      loanDeltaTenths: undefined,
      parkEntryFeeTenths: undefined,
      researchFunding: undefined,
      campaignWeeks: undefined,
      researchFocus: undefined,
      adCampaign: "ride_voucher",
      rideId: 1,
    });
    assert.deepEqual(engine.guestActions.at(-1), {
      guestId: 10,
      action: "move_to_zone",
      name: undefined,
      zoneId: 1,
    });
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("live/management resolves ride_breakdown, vehicle_crash, zone patrol hiring, ride_voucher, and move_to_zone", async () => {
  const grid = makeParkGrid(32, 32, 112);
  grid.applyTiles(
    Array.from({ length: 6 }, (_, i) => ({
      ...grid.get(14 + i, 16)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 0b0101,
    })),
  );

  const world = makeStubWorld();
  world.rides[0] = {
    ...world.rides[0]!,
    id: 7,
    name: "Crash Coaster",
    crashed: true,
    stations: [{ x: tileToWorld(15), y: tileToWorld(15), z: 112, hasEntrance: true, hasExit: true,
      exit: { x: tileToWorld(15), y: tileToWorld(16), z: 112, direction: 3 } }],
  };
  world.analysis.zones = [{ id: 1, name: "West Midway", centerX: 16, centerY: 16, rideIds: [7], buildableTiles: 80, trafficScore: 20 }];

  const executed: EngineActionCall[] = [];
  const focuses: Array<{ x: number; y: number }> = [];
  let pinned = false;
  const client = {
    getResearch: async () => ({ priorities: ["rollercoaster", "shop"], funding: 2 }),
    getRides: async () => world.rides,
    getStaff: async () => executed.some(c=>c.action==="staffhire" && c.args.staffType===0) ? [{
      id:55,staffType:"handyman",x:16*32,y:16*32,orders:7,
      patrol:executed.some(c=>c.action==="staffsetpatrolarea") ? [16,17,18,19].map(x=>({x,y:16})) : [],
      patrolMode:pinned ? "manual":"auto",
    }] : [],
    getGuestsSummary:async()=>world.guests,
    setStaffPatrolMode:async(id:number,mode:string)=>{ assert.equal(id,55); assert.equal(mode,"manual"); pinned = true; },
    getSnapshot: async () => world.snapshot,
    executeBatch: async (calls: EngineActionCall[]) => {
      executed.push(...calls);
      return {
        completedCount: calls.length,
        results: calls.map((c) => ({
          ok: true,
          error: 0,
          cost: 0,
          data: c.action === "staffhire" ? { peep: 55 } : undefined,
        })),
      };
    },
  } as unknown as IpcClient;

  const stage = new HeadlessStage();
  stage.focus = async (target) => {
    focuses.push({ x: target.x, y: target.y });
  };
  const ctx: LiveContext = {
    client,
    world: { getGrid: async () => grid, peekGrid: () => grid } as never,
    stage,
    catalog: new EngineCatalog(client, ""),
    scenes: new SceneRunner(client, stage),
  };

  // A delayed breakdown response should focus the ride without repeated hires.
  world.rides[0]!.brokenDown = true;
  world.staff = [];
  const bd = await liveManagement.resolveCrisis(
    ctx,
    { eventId: 1, kind: "ride_breakdown", summary: "Broke", options: [], defaultChoice: 1, rideId: 7 },
    1,
    world,
  );
  assert.equal(bd.ok, true);
  assert.equal(bd.message.includes("Focused camera"), true);
  assert.equal(focuses.length >= 1, true);

  assert.ok(executed.some(c => c.action === "staffhire"));
  executed.length = 0;
  const event = {eventId:2, kind:"ride_breakdown" as const, summary:"Broke", options:[], defaultChoice:1, rideId:7};
  world.staff = [{ id:1, name:"Joe", staffType:"mechanic", orders:2, x:100,y:100 }];
  await liveManagement.resolveCrisis(ctx,event,1,world);
  assert.ok(!executed.some(c=>c.action==="staffhire"));
  world.staff = [];
  world.rides[0]!.brokenDown = false;
  await liveManagement.resolveCrisis(ctx,event,1,world);
  assert.ok(!executed.some(c=>c.action==="staffhire"));

  // 2. vehicle_crash choice 1 closes crashed ride twice and resets it
  executed.length = 0;
  focuses.length = 0;
  const cr1 = await liveManagement.resolveCrisis(
    ctx,
    { eventId: 2, kind: "vehicle_crash", summary: "Crash", options: [], defaultChoice: 1, rideId: 7 },
    1,
    world,
  );
  assert.equal(cr1.ok, true);
  assert.equal(cr1.message.includes("Closed and reset crashed ride"), true);
  assert.deepEqual(
    executed.map((c) => [c.action, c.args.ride, c.args.status]),
    [
      ["ridesetstatus", 7, RideStatus.CLOSED],
      ["ridesetstatus", 7, RideStatus.CLOSED],
    ],
  );
  assert.equal(focuses.length, 1);

  // 3. vehicle_crash choice 2 focuses camera and returns ride inspection report
  const cr2 = await liveManagement.resolveCrisis(
    ctx,
    { eventId: 3, kind: "vehicle_crash", summary: "Crash", options: [], defaultChoice: 1, rideId: 7 },
    2,
    world,
  );
  assert.equal(cr2.ok, true);
  assert.equal(cr2.message.includes("Crash Coaster"), true);

  // 4. manageStaff with zoneId hires staff, sets patrol box, and pins ID
  executed.length = 0;
  const st = await liveManagement.manageStaff(ctx, { action: "hire_handyman", zoneId: 1, world });
  assert.equal(st.ok, true);
  assert.equal(st.message.includes("patrolling West Midway"), true);
  assert.equal(pinned, true);

  assert.ok(
    executed.some((c) => c.action === "staffsetpatrolarea" && c.args.id === 55 && c.args.x1 === 16*32 && c.args.x2 === 19*32 && c.args.y1 === 16*32),
  );

  // 5. manageFinances ride_voucher sends ride_id as item
  executed.length = 0;
  await liveManagement.manageFinances(ctx, { adCampaign: "ride_voucher", rideId: 7 });
  assert.deepEqual(executed[0], {
    action: "parkmarketing",
    args: { type: AdCampaignType.ride_voucher, item: 7, duration: 2 },
  });

  executed.length = 0;
  await liveManagement.manageFinances(ctx, { researchFunding: 0, adCampaign: "ride_ads", rideId: 7, campaignWeeks: 6 });
  assert.deepEqual(executed, [
    { action: "parksetresearchfunding", args: { priorities: 36, fundingAmount: 0 } },
    { action: "parkmarketing", args: { type: 5, item: 7, duration: 6 } },
  ]);

  // 6. guest_action move_to_zone picks up and places guest onto reachable zone path tile
  executed.length = 0;
  const mv = await liveManagement.guestAction(ctx, { guestId: 10, action: "move_to_zone", zoneId: 1, world });
  assert.equal(mv.ok, true);
  assert.equal(mv.message.includes('Moved "Guest 10" to West Midway'), true);
  assert.equal(executed.length, 2);
  assert.equal(executed[0]?.action, "peeppickup");
  assert.equal(executed[1]?.action, "peeppickup");

  // 7. listBuildCatalog separates facilities and shop_stall cleanly
  world.research.inventedRides = [
    { category: "shop", rideType: RideType.FOOD_STALL, objectIndex: 0, identifier: "FOOD", name: "Burger Stall" },
    { category: "shop", rideType: RideType.TOILETS, objectIndex: 1, identifier: "TOIL", name: "Restroom" },
  ];
  const shops = await listBuildCatalog(ctx, "shop_stall", world);
  const facs = await listBuildCatalog(ctx, "facilities", world);
  assert.deepEqual(shops.map((s) => s.label), ["Burger Stall"]);
  assert.deepEqual(facs.map((f) => f.label), ["Restroom"]);
});

test("start_build and inspect_park support optional page pagination without breaking single-page output", async () => {
  // 1. formatBuildCatalog: single page omits footer; multi-page keeps global item_number and prompts next page only before the end.
  const shortCatalog = Array.from({ length: 5 }, (_, i) => ({ number: i + 1, label: `Ride ${i + 1}` }));
  const shortOut = formatBuildCatalog("gentle_ride", shortCatalog);
  assert.equal(shortOut.includes("Page "), false);

  const longCatalog = Array.from({ length: 16 }, (_, i) => ({ number: i + 1, label: `Coaster ${i + 1}` }));
  const page1 = formatBuildCatalog("prebuilt_coaster", longCatalog, 1);
  assert.equal(page1.includes("1. Coaster 1"), true);
  assert.equal(page1.includes("12. Coaster 12"), true);
  assert.equal(page1.includes("13. Coaster 13"), false);
  assert.equal(page1.includes('Page 1/2 (showing 1-12 of 16). Call start_build(category="prebuilt_coaster", page=2) for more.'), true);

  const page2 = formatBuildCatalog("prebuilt_coaster", longCatalog, 2);
  assert.equal(page2.includes("13. Coaster 13"), true);
  assert.equal(page2.includes("16. Coaster 16"), true);
  assert.equal(page2.includes("Page 2/2 (showing 13-16 of 16)."), true);
  assert.equal(page2.includes("for more"), false);

  // 2. formatInspectReport: rides, staff, research (>15), and zones (>8) paginate on page 2 while short lists stay footer-free.
  const world = makeStubWorld();
  const singleRides = formatInspectReport("rides", world);
  assert.equal(singleRides.includes("Page "), false);

  world.rides = Array.from({ length: 18 }, (_, i) => ({
    ...world.rides[0]!,
    id: i + 1,
    name: `Attr ${i + 1}`,
  }));
  assert.equal(formatInspectReport("rides", world, 1).includes('inspect_park(topic="rides", page=2)'), true);
  const ridesP2 = formatInspectReport("rides", world, 2);
  assert.equal(ridesP2.includes("#16 \"Attr 16\""), true);
  assert.equal(ridesP2.includes("#1 \"Attr 1\""), false);
  assert.equal(ridesP2.includes("Page 2/2 (showing 16-18 of 18)."), true);

  world.staff = Array.from({ length: 17 }, (_, i) => ({
    id: i + 1,
    name: `Staff ${i + 1}`,
    staffType: "handyman",
    x: 320,
    y: 320,
    z: 0,
    orders: 0,
    isPatrolling: false,
  }));
  assert.equal(formatInspectReport("staff", world, 2).includes('#17 "Staff 17"'), true);

  world.research.inventedRides = Array.from({ length: 18 }, (_, i) => ({
    category: "rollercoaster",
    rideType: 52,
    objectIndex: i,
    identifier: `RC${i}`,
    name: `Invented Coaster ${i + 1}`,
  }));
  const researchP2 = formatInspectReport("research", world, 2);
  assert.equal(researchP2.includes("Invented Coaster 18"), true);
  assert.equal(researchP2.includes("Invented Coaster 1 "), false);
  assert.equal(researchP2.includes("Page 2/2 (showing 16-18 of 18)."), true);

  world.analysis.zones = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    name: `Zone ${i + 1}`,
    centerX: 10 + i,
    centerY: 10,
    buildableTiles: 20,
    trafficScore: 5,
    rideIds: [],
  }));
  const zonesP2 = formatInspectReport("zones", world, 2);
  assert.equal(zonesP2.includes("#10 Zone 10"), true);
  assert.equal(zonesP2.includes("#1 Zone 1"), false);
  assert.equal(zonesP2.includes("Page 2/2 (showing 9-10 of 10)."), true);

  // 3. ParkDirector end-to-end: browse page=2, reject out-of-range page, and select global item_number=15 directly.
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  engine.world = world;
  engine.listBuildCatalog = async () =>
    Array.from({ length: 16 }, (_, i) => ({ number: i + 1, label: `Custom Coaster ${i + 1}` }));
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore({ chaosEnabled: false }) });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");

    let idx = srv.frames.length;
    srv.sendAction("pg-2", "start_build", { category: "prebuilt_coaster", page: 2 });
    const res2 = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "pg-2", idx);
    assert.equal(res2.data?.success, true);
    const ctx2 = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("16. Custom Coaster 16"),
      idx,
    );
    assert.equal(String(ctx2.data?.message).includes("12. Custom Coaster 12"), false);

    idx = srv.frames.length;
    srv.sendAction("pg-bad", "start_build", { category: "prebuilt_coaster", page: 99 });
    const resBad = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "pg-bad", idx);
    assert.equal(resBad.data?.success, false);
    assert.equal(String(resBad.data?.message).includes("Only 2 page(s) available"), true);

    idx = srv.frames.length;
    srv.sendAction("pg-pick", "start_build", { category: "prebuilt_coaster", item_number: 15 });
    const resPick = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "pg-pick", idx);
    assert.equal(resPick.data?.success, true);
    assert.equal(String(resPick.data?.message).includes("Custom Coaster 15"), true);
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    await director.idle();

    // Cancel menu and verify inspect_park(topic="rides", page=2)
    idx = srv.frames.length;
    srv.sendAction("pg-cancel", "cancel_build", {});
    await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "pg-cancel", idx);
    await director.idle();

    idx = srv.frames.length;
    srv.sendAction("pg-insp", "inspect_park", { topic: "rides", page: 2 });
    const resInsp = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "pg-insp", idx);
    assert.equal(resInsp.data?.success, true);
    await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes('Attr 18') && String(f.data?.message).includes("Page 2/2"),
      idx,
    );
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("rain ending offers restore, keep and custom prices only for affected kiosks", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 1000, crisisCooldownMs: 0 });
  const kiosks = [25, 40, 200, 15].map((price, i) => ({
    ...engine.world.rides[0]!, id: i + 2, type: RideType.INFORMATION_KIOSK, price: [10, price],
  }));
  engine.world.rides.push(...kiosks);
  const client = {
    async executeBatch(calls: EngineActionCall[]) {
      for (const call of calls) {
        assert.equal(call.action, "ridesetprice");
        assert.equal(call.args.isPrimaryPrice, false);
        kiosks.find(k => k.id === call.args.ride)!.price[1] = Number(call.args.price);
      }
      return { completedCount: calls.length, results: calls.map(() => ({ ok: true })) };
    },
  } as unknown as IpcClient;
  const ctx = { scenes: new SceneRunner(client, new HeadlessStage()) } as LiveContext;
  engine.resolveCrisis = (event, choice) => liveManagement.resolveCrisis(ctx, event, choice, engine.world);
  const weather = engine.world.snapshot.weather;
  async function prompt(current: string) {
    weather.current = current;
    const start = srv.frames.length;
    await director.checkWorldTriggers();
    const force = await srv.waitForFrame(f => f.command === "actions/force", start);
    const state = String(force.data?.state);
    if (current === "sunny") assert.match(state, /Restore previous prices.*\n.*Keep.*\n.*price_dollars/);
    return Number(/event_id=(\d+)/.exec(state)![1]);
  }
  async function answer(event_id: number, choice: number, price?: number, valid = true) {
    const start = srv.frames.length;
    const id = String(start);
    srv.sendAction(id, "resolve_event", { event_id, choice, price_dollars: price });
    const response = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, start);
    assert.equal(response.data?.success, valid);
    await director.idle();
  }
  const prices = () => kiosks.map(k => k.price[1]);
  try {
    await director.start();
    await answer(await prompt("rain"), 1);
    assert.deepEqual(prices(), [200, 200, 200, 200]);
    weather.current = "heavyRain";
    await director.checkWorldTriggers();
    kiosks[3]!.price[1] = 30;
    const start = srv.frames.length;
    const expired = await prompt("sunny");
    await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("timed out -> default #1"), start);
    assert.deepEqual(prices(), [25, 40, 200, 30]);

    await answer(expired, 3, 9);
    assert.deepEqual(prices(), [25, 40, 200, 30], "a late forced reply cannot overwrite the default");
    await answer(await prompt("thunder"), 1);
    const dry = await prompt("sunny");
    await answer(dry, 3, undefined, false);
    await answer(dry, 3, 21, false);
    await answer(dry, 3, 3.5);
    assert.deepEqual(prices(), [35, 35, 200, 35]);

    const late = await prompt("rain");
    weather.current = "sunny";
    await answer(late, 1);
    assert.deepEqual(prices(), [35, 35, 200, 35]);
    await answer(await prompt("heavyRain"), 1);
    const resumed = await prompt("sunny");
    weather.current = "rain";
    await answer(resumed, 1);
    assert.deepEqual(prices(), [200, 200, 200, 200]);
    await answer(await prompt("sunny"), 2);
    assert.deepEqual(prices(), [200, 200, 200, 200]);
    assert.ok(kiosks.every(k => k.price[0] === 10));
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("breakdown reports distinguish an entrance-only station from the repair exit", () => {
  const world = makeStubWorld();
  const ride = world.rides[0]!;
  const station = ride.stations[0]!;
  ride.brokenDown = true;
  ride.stations = [
    { ...station, stationIndex: 0, exit: { x: 320, y: 352, z: 112 }, hasEntrance: false },
    { ...station, stationIndex: 1, hasExit: false },
  ];
  assert.match(formatInspectReport("rides", world), /station 0 exit \(10,11\) covered by none station 1 \(entrance only\)/);
});

test("finance requests repair irrelevant targets, preserve ride zero and detect repeated rejections", async () => {
  const srv = await MockNeuroServer.start();
  const logs: string[] = [];
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, onLog: line => logs.push(line) });
  const engine = new StubDirectorEngine();
  engine.world.rides[0].id = 0;
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore() });
  let sequence = 0;
  async function send(args: Record<string, unknown>, success: boolean) {
    const id = "finance-" + sequence++;
    srv.sendAction(id, "manage_finances", args);
    const result = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id);
    assert.equal(result.data?.success, success, String(result.data?.message));
    await director.idle();
    return String(result.data?.message);
  }
  try {
    await director.start();
    await srv.waitForFrame(f => f.command === "actions/register");
    for (const ad_campaign of ["free_entry", "half_price", "park_ads"]) {
      await send({ ad_campaign, ride_id: 0, campaign_weeks: "4" }, true);
      const change = engine.financeCalls.at(-1)!;
      assert.equal(change.rideId, undefined);
      assert.equal(change.adCampaign, ad_campaign);
      assert.equal(change.campaignWeeks, 4);
    }
    const missing = { ad_campaign: "ride_ads", campaign_weeks: 3 };
    assert.doesNotMatch(await send(missing, false), /Unchanged/);
    assert.match(await send({ campaign_weeks: 3, ad_campaign: "ride_ads" }, false), /failed 2 times.*ride_id/);
    assert.match(await send(missing, false), /failed 3 times/);
    assert.equal(logs.filter(s => s.includes("Repeated SDK rejection")).length, 1);
    assert.equal(engine.financeCalls.length, 3);
    await send({ ...missing, ride_id: "0" }, true);
    assert.equal(engine.financeCalls.at(-1)?.rideId, 0);
    assert.doesNotMatch(await send(missing, false), /Unchanged/);
    await send({ ...missing, ride_id: "0x0" }, false);
    await send({ ad_campaign: "park_ads", campaign_weeks: "7" }, false);
    assert.equal(engine.financeCalls.length, 4);
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});
