import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { RideSetSetting } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { MockDirector } from "../packages/orchestrator/src/director/mock.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { createSession } from "../packages/orchestrator/src/session/session.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { parseTd6, type ParsedTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { parseOptions } from "./helpers/menu.ts";
import { StubDirectorEngine } from "./helpers/stub-engine.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("ParkDirector manages COASTER_BUILDER lifecycle, step_id guards, undo/tune/fix/finish/scrap, and reconnects with only builder tools", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const settings = new SettingsStore({ autoPauseOnModal: false });
  const director = new ParkDirector(neuro, engine, { settings });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const startupIdx = srv.frames.length;

    // 1. Out-of-mode coaster action rejected in PARK_DIRECTOR
    let idx = srv.frames.length;
    srv.sendAction("act-oos-add", "add_element", { step_id: 1, choice: 1 });
    const oosAdd = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-oos-add", idx);
    assert.equal(oosAdd.data?.success, false);
    assert.equal(String(oosAdd.data?.message).includes("No custom coaster draft"), true);

    // 2. Enter PLACEMENT_MODE for custom_coaster -> choose_site -> enter COASTER_BUILDER
    idx = srv.frames.length;
    srv.sendAction("act-start", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    assert.equal(director.getMode(), "PLACEMENT_MODE");
    const menuId = director.getActiveMenu()!.menuId;

    idx = srv.frames.length;
    srv.sendAction("act-site", "choose_site", { menu_id: menuId, choice: 1, name: "Twisted Viper" });
    const siteRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-site", idx);
    assert.equal(siteRes.data?.success, true);

    const force1 = await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
    );
    assert.equal(director.getMode(), "COASTER_BUILDER");
    const draft1 = director.getActiveCoasterDraft()!;
    assert.equal(draft1.rideName, "Twisted Viper");
    assert.equal(draft1.stepId, 1);
    assert.equal(String(force1.data?.state).includes("step_id=1"), true);

    assert.match(String(force1.data?.state), /G-forces/);
    idx = srv.frames.length;
    await settings.update({ coasterMode: "assisted" });
    assert.equal(director.getActiveCoasterDraft(), draft1);

    // Reports cannot replace a forced draft choice. Staff work returns to this step.
    idx = srv.frames.length;
    srv.sendAction("read", "inspect_park", { topic: "rides" });
    const read = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "read", idx);
    assert.equal(read.data?.success, true);
    assert.equal(srv.frames.slice(srv.frames.indexOf(force1) + 1).some(f => f.command === "actions/force"), false);
    await director.idle();
    assert.equal(director.getActiveCoasterDraft()?.stepId, draft1.stepId);
    idx = srv.frames.length;
    assert.ok((force1.data?.action_names as string[]).includes("manage_staff"));
    const world = await engine.refreshWorld();
    world.snapshot.scenario.objectiveType = "guestsAndRating";
    world.snapshot.date.month = 2;
    world.snapshot.rating = 680;
    world.snapshot.rules = { warningDays: 7, gatePrice: true, ridePrices: true, restrictions: [] };
    world.sanitation = { persistent: 42, unassigned: 2, hotspots: [], workers: new Map() };
    srv.sendAction("act-clean", "manage_staff", { action: "hire_cleanup" });
    const resumed = await srv.waitForFrame(f => f.command === "actions/force", idx);
    assert.match(String(resumed.data?.state), /step_id=1[\s\S]*Closure risk[\s\S]*22 days left[\s\S]*manage_staff/);
    assert.deepEqual(engine.staffActions, ["hire_cleanup"]);
    assert.equal(director.getActiveCoasterDraft(), draft1);
    assert.equal(srv.frames.slice(idx).filter(f => f.command === "actions/force").length, 1);
    world.snapshot.rules.warningDays = 0;
    world.sanitation.persistent = 0;
    idx = srv.frames.length;
    srv.sendAction("act-bad-edit", "demolish_ride", { ride_id: 1 });
    const badEdit = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "act-bad-edit", idx);
    assert.equal(badEdit.data?.success, false);

    // 4. Stale step_id rejected
    idx = srv.frames.length;
    srv.sendAction("act-stale-step", "add_element", { step_id: 999, choice: 1 });
    const staleStep = await srv.waitForFrame(
      (f) => f.command === "action/result" && f.data?.id === "act-stale-step",
      idx,
    );
    assert.equal(staleStep.data?.success, false);
    assert.equal(String(staleStep.data?.message).includes("Stale step_id"), true);

    // 5. Add element -> apply_fix -> tune_coaster -> undo_elements -> add close_circuit
    idx = srv.frames.length;
    srv.sendAction("act-add-1", "add_element", { step_id: 1, choice: 1 });
    const add1 = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-add-1", idx);
    assert.equal(add1.data?.success, true);
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes("step_id=2"),
      idx,
    );
    assert.equal(director.getActiveCoasterDraft()!.stepId, 2);
    const updated = srv.frames.slice(idx).find(f => f.command === "actions/force");
    assert.doesNotMatch(String(updated?.data?.state), /Closure risk|Use manage_staff/);

    // Reconnect mid-COASTER_BUILDER restores actions & active force
    const dropIdx = srv.frames.length;
    srv.dropAllClients();
    const replay = await srv.waitForFrame((f) => f.command === "actions/register", dropIdx);
    const names = (replay.data?.actions as { name: string }[]).map(a => a.name);
    assert.deepEqual(names.sort(), ["inspect_park", "stop_work", "resolve_event", "add_element", "manage_staff",
      "undo_elements", "tune_coaster", "apply_fix", "finish_coaster", "scrap_coaster"].sort());
    const reForce = await srv.waitForFrame((f) => f.command === "actions/force", dropIdx);
    assert.equal(((reForce.data?.action_names ?? []) as string[]).includes("add_element"), true);
    assert.equal(String(reForce.data?.state).includes("step_id=2"), true);

    idx = srv.frames.length;
    assert.match(String(reForce.data?.state), /Assisted/);
    assert.doesNotMatch(String(reForce.data?.state), /G-forces|Head:|exit .*mph|Simulated Ratings/);
    await settings.update({ coasterMode: "engineering", chaosEnabled: true });
    srv.sendAction("act-fix", "apply_fix", { step_id: 2, fix_id: 1 });
    const next = await srv.waitForFrame(f => f.command === "actions/force", idx);
    assert.match(String(next.data?.state), /step_id=3[\s\S]*G-forces/);

    idx = srv.frames.length;
    srv.sendAction("act-tune", "tune_coaster", { lift_speed_mph: 7, trains: 2 });
    await srv.waitForFrame((f) => f.command === "actions/force" && String(f.data?.state).includes("step_id=4"), idx);
    assert.equal(director.getActiveCoasterDraft()!.liftSpeedMph, 7);

    idx = srv.frames.length;
    srv.sendAction("act-undo", "undo_elements", { count: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force" && String(f.data?.state).includes("step_id=5"), idx);

    idx = srv.frames.length;
    srv.sendAction("act-close", "add_element", { step_id: 5, choice: 2 });
    const closeForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes("step_id=6"),
      idx,
    );
    assert.equal(String(closeForce.data?.state).includes("CIRCUIT CLOSED"), true);

    assert.deepEqual(srv.frames.slice(srv.frames.indexOf(reForce)).filter(f =>
      f.command === "actions/register" || f.command === "actions/unregister"), []);

    // 6. Finish coaster -> returns to PARK_DIRECTOR
    idx = srv.frames.length;
    srv.sendAction("act-finish", "finish_coaster", {
      name: "Twisted Viper",
      price_dollars: 5.5,
      open_immediately: true,
      save_td6: true,
    });
    const finRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-finish", idx);
    assert.equal(finRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Twisted Viper"), idx);
    assert.equal(director.getMode(), "PARK_DIRECTOR");
    assert.equal(director.getActiveCoasterDraft(), null);

    const parkDelta = srv.frames.slice(idx).find(f => f.command === "actions/register");
    assert.ok((parkDelta?.data?.actions as { name: string }[]).some(a => a.name === "guest_action"));

    // 7. Second draft: verify scrap_coaster demolishes draft and returns cleanly to PARK_DIRECTOR
    idx = srv.frames.length;
    srv.sendAction("act-start-2", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const menuId2 = director.getActiveMenu()!.menuId;

    idx = srv.frames.length;
    srv.sendAction("act-site-2", "choose_site", { menu_id: menuId2, choice: 1 });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("scrap_coaster"),
      idx,
    );
    assert.equal(director.getMode(), "COASTER_BUILDER");

    idx = srv.frames.length;
    srv.sendAction("act-scrap", "scrap_coaster", {});
    const scrapRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "act-scrap", idx);
    assert.equal(scrapRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Scrapped"), idx);
    assert.equal(director.getMode(), "PARK_DIRECTOR");
    assert.equal(engine.coasterEvents.includes("scrap"), true);

    // One swap before the first draft prompt, none for individual edits.
    const churnBeforeDrop = srv.frames
      .slice(startupIdx, dropIdx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churnBeforeDrop.map(f => f.command), ["actions/unregister", "actions/register"]);
    assert.ok(srv.frames.indexOf(churnBeforeDrop[1]!) < srv.frames.indexOf(force1));
    const added = (churnBeforeDrop[1]!.data?.actions as { name: string }[]).map(a => a.name);
    assert.deepEqual(added.sort(), (force1.data?.action_names as string[]).filter(n => n !== "manage_staff").sort());
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Live headless OpenRCT2 E2E COASTER_BUILDER builds, closes, tunes, opens, and exports a custom coaster", needsGame(), async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-coaster-builder-user");
  const tracksOutDir = path.join(testUserDir, "track");
  if (fs.existsSync(tracksOutDir)) {
    fs.rmSync(tracksOutDir, { recursive: true, force: true });
  }

  const game = {
    userDir: testUserDir,
    ipcPort: 19859,
    hostPort: 11897,
    settings: { autoPauseOnModal: false },
  };
  await withLiveDirector(game, async ({ session, srv }) => {
    // Take a modest bank loan so track construction never stalls on Crazy Castle's tight starting cash
    let idx = srv.frames.length;
    srv.sendAction("live-loan", "manage_finances", { loan_delta_dollars: 15000 });
    await srv.waitForReady(idx, 15_000);

    // 1. Browse unlocked custom_coaster options
    idx = srv.frames.length;
    srv.sendAction("live-browse", "start_build", { category: "custom_coaster" });
    const catCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Available custom_coaster options"),
      idx,
      15_000,
    );
    assert.ok(String(catCtx.data?.message).includes("1."), "Expected at least one tracked coaster in catalog");

    // Routing and native departure probes compete with other headless games in the full suite.
    const stationSearchTimeoutMs = 45_000;
    // 2. Propose verified 4-tile station sites for coaster #1
    await srv.waitForReady(idx);
    idx = srv.frames.length;
    srv.sendAction("live-propose", "start_build", { category: "custom_coaster", item_number: 1, prefer_tunnels: true });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, stationSearchTimeoutMs);
    assert.equal(session.director.getMode(), "PLACEMENT_MODE");
    const menu = session.director.getActiveMenu()!;
    assert.ok(menu.proposals.length >= 1, "Expected at least one custom coaster station site on Crazy Castle");

    // 3. Commit site #1 -> place station and enter COASTER_BUILDER
    idx = srv.frames.length;
    srv.sendAction("live-site", "choose_site", { menu_id: menu.menuId, choice: 1, name: "Neuro Express" });
    const enterForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
      15_000,
    );
    assert.equal(session.director.getMode(), "COASTER_BUILDER");
    assert.equal((await session.ipc.getSnapshot()).paused, true);
    let currentState = String(enterForce.data?.state ?? "");
    let draft = session.director.getActiveCoasterDraft()!;
    const builtRideId = draft.rideId;

    // 4. Add lift hill
    const liftOpt = parseOptions(currentState).find((o) => /lift/i.test(o.text)) ?? parseOptions(currentState)[0]!;
    idx = srv.frames.length;
    srv.sendAction("live-add-lift", "add_element", { step_id: draft.stepId, choice: liftOpt.choice });
    const afterLiftForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
      idx,
      15_000,
    );
    draft = session.director.getActiveCoasterDraft()!;
    assert.equal(draft.sectionCount, 1);

    // 5. Tune lift speed live
    idx = srv.frames.length;
    srv.sendAction("live-tune", "tune_coaster", { lift_speed_mph: 6 });
    const afterTuneForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
      idx,
      15_000,
    );
    draft = session.director.getActiveCoasterDraft()!;
    currentState = String(afterTuneForce.data?.state ?? afterLiftForce.data?.state ?? "");

    // 6. Add a drop, then test undo_elements(1), then re-add drop
    const dropOpt = parseOptions(currentState).find((o) => /drop/i.test(o.text)) ?? parseOptions(currentState)[0]!;
    idx = srv.frames.length;
    srv.sendAction("live-add-drop-1", "add_element", { step_id: draft.stepId, choice: dropOpt.choice });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
      idx,
      15_000,
    );
    assert.equal(session.director.getActiveCoasterDraft()!.sectionCount, 2);

    // The plugin keeps placed track in a cache it updates from executed actions; it has to follow every edit.
    const liveRideId = session.director.getActiveCoasterDraft()!.rideId;
    const trackCount = async (): Promise<number> => (await session.ipc.getRideTracks(liveRideId)).pieces.length;
    const piecesBeforeUndo = await trackCount();
    assert.ok(piecesBeforeUndo > 4, "the station and the added sections are all reported");

    idx = srv.frames.length;
    srv.sendAction("live-undo", "undo_elements", { count: 1 });
    const afterUndoForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes("step_id="),
      idx,
      15_000,
    );
    draft = session.director.getActiveCoasterDraft()!;
    assert.equal(draft.sectionCount, 1, "undo_elements must remove the last section");
    assert.ok((await trackCount()) < piecesBeforeUndo, "undone track is gone from the plugin's track cache");
    currentState = String(afterUndoForce.data?.state ?? "");

    const dropOpt2 = parseOptions(currentState).find((o) => /drop/i.test(o.text)) ?? parseOptions(currentState)[0]!;
    idx = srv.frames.length;
    srv.sendAction("live-add-drop-2", "add_element", { step_id: draft.stepId, choice: dropOpt2.choice });
    let loopForce = await srv.waitForFrame(
      (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
      idx,
      15_000,
    );
    draft = session.director.getActiveCoasterDraft()!;
    currentState = String(loopForce.data?.state ?? "");

    // 7. Add hill/turn if close circuit isn't ready or until close circuit is offered cleanly
    for (let step = 0; step < 4; step++) {
      const opts = parseOptions(currentState);
      const closeOpt = opts.find((o) => /Close circuit/i.test(o.text));
      if (closeOpt && draft.sectionCount >= 2) {
        idx = srv.frames.length;
        srv.sendAction(`live-close-${step}`, "add_element", { step_id: draft.stepId, choice: closeOpt.choice });
        loopForce = await srv.waitForFrame(
          (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
          idx,
          15_000,
        );
        draft = session.director.getActiveCoasterDraft()!;
        currentState = String(loopForce.data?.state ?? "");
        break;
      }
      const nextOpt =
        opts.find((o) => !/Close circuit|\[WARN:/i.test(o.text) && /hill|turn|banked/i.test(o.text)) ??
        opts.find((o) => !/Close circuit/i.test(o.text)) ??
        opts[0]!;
      idx = srv.frames.length;
      srv.sendAction(`live-elem-${step}`, "add_element", { step_id: draft.stepId, choice: nextOpt.choice });
      loopForce = await srv.waitForFrame(
        (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
        idx,
        15_000,
      );
      draft = session.director.getActiveCoasterDraft()!;
      currentState = String(loopForce.data?.state ?? "");
      if (draft.isClosed) break;
    }

    assert.equal(draft.isClosed, true, `Expected circuit to close cleanly:\n${currentState}`);
    assert.ok(draft.sim.ratings, "Closed circuit should include simulated E/I/N ratings");

    // Change what is disclosed while the same completed circuit awaits a decision.
    const originalPieces = await trackCount();
    idx = srv.frames.length;
    const limited = await session.controller.updateSettings({ coasterMode: "assisted" });
    assert.equal(limited.activeCoasterDraft?.stepId, draft.stepId);
    assert.equal(limited.activeCoasterDraft?.sim, undefined);
    assert.equal(limited.activeCoasterDraft?.headSpeedMph, undefined);
    // Mode changes update the pending prompt for reconnect without duplicating it.
    srv.dropAllClients();
    const hidden = await srv.waitForFrame(f => f.command === "actions/force", idx, 15_000);
    assert.equal(srv.frames.slice(idx).filter(f => f.command === "actions/force").length, 1);
    assert.match(String(hidden.data?.state), /Assisted/);
    assert.doesNotMatch(String(hidden.data?.state), /Simulated Ratings|G-forces|Max speed|E=/);
    idx = srv.frames.length;
    const full = await session.controller.updateSettings({ coasterMode: "engineering" });
    assert.deepEqual(full.activeCoasterDraft?.sim?.ratings, draft.sim.ratings);
    // Mode changes update the pending prompt for reconnect without duplicating it.
    srv.dropAllClients();
    const visible = await srv.waitForFrame(f => f.command === "actions/force", idx, 15_000);
    assert.equal(srv.frames.slice(idx).filter(f => f.command === "actions/force").length, 1);
    assert.match(String(visible.data?.state), /Simulated Ratings/);
    assert.equal(await trackCount(), originalPieces);

    // 8. Finish coaster (place entrance/exit huts + queue/exit paths, open ride, export .td6)
    idx = srv.frames.length;
    srv.sendAction("live-finish", "finish_coaster", {
      name: "Neuro Express",
      price_dollars: 5,
      open_immediately: true,
      save_td6: true,
    });
    const finRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "live-finish", idx, 15_000);
    assert.equal(finRes.data?.success, true);

    const finCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes('Finished & opened custom coaster "Neuro Express"'),
      idx,
      15_000,
    );
    await srv.waitForReady(idx);
    assert.equal(session.director.getMode(), "PARK_DIRECTOR");
    assert.equal((await session.ipc.getSnapshot()).paused, false);
    const finMsg = String(finCtx.data?.message ?? "");
    assert.ok(finMsg.includes("E="), `Expected E/I/N ratings in finish message, got: ${finMsg}`);

    // Verify live park ride state
    const rides = await session.ipc.getRides();
    const built = rides.find((r) => r.id === builtRideId);
    assert.ok(built, "Finished custom coaster should exist in live park rides");
    assert.equal(built.name, "Neuro Express");
    assert.equal(built.status, "open");
    assert.equal(built.operation?.numCarsPerTrain, draft.numCarsPerTrain);
    assert.equal(built.operation?.numTrains, draft.numTrains);
    assert.equal(built.stations[0]?.hasEntrance, true);
    assert.equal(built.stations[0]?.hasExit, true);

    // Verify exported .td6 file parses cleanly
    assert.match(finMsg, /Saved as "Neuro Express" in the prebuilt_coaster list\./);
    const expectedTd6 = path.join(tracksOutDir, "Neuro Express.td6");
    assert.equal(fs.existsSync(expectedTd6), true, `Expected exported .td6 at ${expectedTd6}`);
    const parsedTd6 = parseTd6(fs.readFileSync(expectedTd6), "Neuro Express");
    assert.ok(parsedTd6.trackElements.length >= 10);

    // 9. Change settings her builder does not offer and save again, as a human might from the ride window
    const custom = { departFlags: 67, minWaitingTime: 17, maxWaitingTime: 44, numCircuits: 2 };
    const { DEPARTURE, MIN_WAITING_TIME, MAX_WAITING_TIME, NUM_CIRCUITS } = RideSetSetting;
    const changed = await session.ipc.executeBatch([
      [DEPARTURE, custom.departFlags], [MIN_WAITING_TIME, custom.minWaitingTime],
      [MAX_WAITING_TIME, custom.maxWaitingTime], [NUM_CIRCUITS, custom.numCircuits],
    ].map(([setting, value]) => ({ action: "ridesetsetting", args: { ride: builtRideId, setting, value } })));
    assert.ok(changed.results.every(r => r.ok), JSON.stringify(changed.results));
    const humanSave = path.join(tracksOutDir, "Human Express.td6");
    assert.ok((await session.ipc.coasterExportTd6({ rideId: builtRideId, filePath: humanSave })).ok);

    // 10. Both are in the prebuilt list without a restart, and building one keeps its settings
    idx = srv.frames.length;
    srv.sendAction("saved-browse", "start_build", { category: "prebuilt_coaster" });
    const saved = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Available prebuilt_coaster options"), idx, 15_000);
    const listed = String(saved.data?.message);
    assert.match(listed, /Neuro Express \(.*player-saved design/);
    const item = Number(listed.match(/(\d+)\. Human Express \(.*player-saved design/)?.[1]);
    assert.ok(item, listed);
    await srv.waitForReady(idx);
    idx = srv.frames.length;
    srv.sendAction("saved-propose", "start_build", { category: "prebuilt_coaster", item_number: item });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, stationSearchTimeoutMs);
    const savedMenu = session.director.getActiveMenu();
    assert.ok(savedMenu?.proposals.length, "the saved design fits somewhere on Crazy Castle");
    idx = srv.frames.length;
    srv.sendAction("saved-site", "choose_site", { menu_id: savedMenu.menuId, choice: 1, name: "Second Express" });
    await srv.waitForReady(idx, 30_000);
    const second = (await session.ipc.getRides()).find(r => r.name === "Second Express");
    assert.ok(second, "the saved design was built");
    const copyFile = path.join(testUserDir, "copy.td6");
    assert.ok((await session.ipc.coasterExportTd6({ rideId: second.id, filePath: copyFile })).ok);
    const original = parseTd6(fs.readFileSync(humanSave), "ride");
    const copy = parseTd6(fs.readFileSync(copyFile), "ride");
    const settings = (d: ParsedTd6) => ({
      rideMode: d.rideMode, numberOfTrains: d.numberOfTrains, numberOfCarsPerTrain: d.numberOfCarsPerTrain,
      departFlags: d.departFlags, minWaitingTime: d.minWaitingTime, maxWaitingTime: d.maxWaitingTime,
      liftHillSpeed: d.liftHillSpeed, numCircuits: d.numCircuits,
    });
    assert.deepEqual(settings(copy), settings(original));
    for (const [key, value] of Object.entries(custom)) assert.equal(copy[key as keyof typeof custom], value, key);
    assert.deepEqual(copy.trackElements, original.trackElements);

    // 11. Quick scrap_coaster live check
    idx = srv.frames.length;
    srv.sendAction("live-scrap-propose", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, stationSearchTimeoutMs);
    const scrapMenu = session.director.getActiveMenu()!;

    idx = srv.frames.length;
    srv.sendAction("live-scrap-site", "choose_site", { menu_id: scrapMenu.menuId, choice: 1, name: "Temp Scrap" });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("scrap_coaster"),
      idx,
      15_000,
    );
    assert.equal((await session.ipc.getSnapshot()).paused, true);
    const scrapRideId = session.director.getActiveCoasterDraft()!.rideId;

    idx = srv.frames.length;
    srv.sendAction("live-scrap-now", "scrap_coaster", {});
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Scrapped"), idx, 15_000);
    assert.equal(session.director.getMode(), "PARK_DIRECTOR");

    assert.equal((await session.ipc.getRideTracks(scrapRideId)).pieces.length, 0, "no track of a scrapped ride remains");

    assert.equal((await session.ipc.getSnapshot()).paused, false);
    const ridesAfterScrap = await session.ipc.getRides();
    assert.equal(
      ridesAfterScrap.some((r) => r.id === scrapRideId),
      false,
      "Scrapped draft ride should be completely removed from the park",
    );
  });
});

test("MockDirector coaster_demo playbook builds, closes, and opens a custom roller coaster on Crazy Castle", needsGame(), async () => {
  const config = loadConfig();
  const mock = new MockDirector({
    port: 0,
    thinkMs: 0,
    stepIntervalMs: 60,
    loop: false,
    playbook: "coaster_demo",
  });
  await mock.start();

  const session = createSession({
    config,
    headless: true,
    neuroWsUrl: mock.getWsUrl(),
    ipcRequestTimeoutMs: 20_000,
    launch: {
      userDataPath: path.resolve(config.rootDir, "run/test-coaster-demo-user"),
      ipcPort: 19874,
      hostPort: 11915,
    },
    settings: { autoPauseOnModal: false },
  });

  try {
    await session.connect();
    await session.startDirector({ waitForNeuro: true });

    const deadline = Date.now() + 35_000;
    let opened: Array<{ id: number; name: string; status: string }> = [];
    while (Date.now() < deadline) {
      const rides = await session.ipc.getRides();
      opened = rides.filter((r) => r.name.startsWith("Neuro Coaster") && r.status === "open");
      if (opened.length >= 1) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    assert.ok(opened.length >= 1, `Expected an opened Neuro Coaster, stats=${JSON.stringify(mock.getStats())}`);
    assert.equal(mock.getStats().actionsRejected, 0, `Unexpected rejected action: ${mock.getStats().lastError ?? ""}`);
  } finally {
    await session.close();
    await mock.close();
  }
});
