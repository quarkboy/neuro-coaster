import assert from "node:assert/strict";
import test from "node:test";
import { PROTOCOL_VERSION } from "@neuro-coaster/protocol";
import { ParkWork } from "../packages/orchestrator/src/director/live/work.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { MockNeuroServer, type RecordedNeuroFrame } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeRainWorld, makeStubWorld } from "./helpers/stub-engine.ts";

async function fixture(t: test.TestContext, motor?: { busy: boolean; whenIdle(): Promise<void> }, briefRefreshTokens?: number) {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}` });
  const engine = Object.assign(new StubDirectorEngine(), { work: new ParkWork(), maintainPatrols: async () => "" });
  const settings = new SettingsStore({ chaosEnabled: true });
  const director = new ParkDirector(neuro, engine, { settings, motor, briefRefreshTokens, maxPendingActions: 2 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(async () => {
    release();
    await director.idle();
    director.stop();
    neuro.close();
    await srv.close();
  });
  await director.start();
  await srv.waitForFrame(f => f.command === "actions/register");
  let seq = 0;
  async function act(name: string, args: Record<string, unknown>, ok = true) {
    const id = "q" + ++seq;
    srv.sendAction(id, name, args);
    const { data } = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id);
    assert.equal(data?.success, ok, name + " " + data?.message);
    return String(data?.message);
  }
  return { srv, director, engine, act, gate, release, settings, neuro };
}

test("a draft step cannot be consumed twice or overtaken by another edit or operator scrap", async t => {
  const { srv, director, engine, act, gate, release } = await fixture(t);
  const add = engine.addCoasterElement.bind(engine);
  engine.addCoasterElement = async choice => {
    await gate;
    return add(choice);
  };
  await act("start_build", { category: "custom_coaster", item_number: 1 });
  await director.idle();
  await act("choose_site", { menu_id: 1, choice: 1 });
  await director.idle();
  const from = srv.frames.length;
  await act("add_element", { step_id: 1, choice: 1 });
  const edits = {
    add_element: { step_id: 1, choice: 2 }, undo_elements: { count: 1 },
    manage_staff: { action: "clean_litter" },
    tune_coaster: { trains: 2 }, apply_fix: { step_id: 1, fix_id: 1 },
    finish_coaster: { name: "Ladybird Flight", open_immediately: true }, scrap_coaster: {},
  };
  for (const [name, args] of Object.entries(edits)) {
    assert.match(await act(name, args, false), /still in progress/);
  }
  assert.equal((await director.forceScrapCoaster()).ok, false);
  await act("inspect_park", { topic: "rides" });
  await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Rides"), from);
  release();
  await director.idle();
  await srv.waitForFrame(f => f.command === "actions/force" && String(f.data?.state).includes("step_id=2"), from);
  assert.equal(srv.frames.slice(from).some(isReady), false);
  assert.deepEqual(engine.coasterEvents, ["add:1"]);
  assert.match(await act("add_element", edits.add_element, false), /Stale step_id/);
  await act("add_element", { step_id: 2, choice: 1 });
  await director.idle();
  assert.deepEqual(engine.coasterEvents, ["add:1", "add:1"]);
});

for (const owner of ["builder", "operator"]) {
  test("coaster cleanup respects a pause owned by the " + owner, async t => {
    const { engine, director, act, settings } = await fixture(t);
    await settings.update({ autoPauseOnModal: true });
    if (owner === "operator") await engine.setPaused(true);
    await act("start_build", { category: "custom_coaster", item_number: 1 });
    await director.idle();
    await act("choose_site", { menu_id: 1, choice: 1 });
    await director.idle();
    const draft = director.getActiveCoasterDraft();
    assert.ok(draft);
    const world = await engine.refreshWorld();
    assert.ok(world.snapshot.paused);
    let pausedDuringCleanup: boolean | undefined;
    engine.manageStaff = async () => {
      pausedDuringCleanup = world.snapshot.paused;
      throw new Error("Interrupted cleanup");
    };
    await act("manage_staff", { action: "clean_litter" });
    await director.idle();
    assert.equal(pausedDuringCleanup, owner === "operator");
    assert.ok(world.snapshot.paused);
    assert.equal(director.getActiveCoasterDraft(), draft);
  });
}

test("site searches and previews reserve the selection until the motor finishes", async t => {
  const { director, engine, act, gate, release } = await fixture(t);
  const scan = engine.proposeSites.bind(engine);
  engine.proposeSites = async (...args) => {
    await gate;
    return scan(...args);
  };
  await act("start_build", { category: "gentle_ride", item_number: 1 });
  assert.match(await act("start_build", { category: "custom_coaster", item_number: 1 }, false), /still in progress/);
  await act("manage_staff", { action: "hire_mechanic" }, false);
  release();
  await director.idle();
  assert.equal(director.getActiveMenu()?.menuId, 1);
  let finish!: () => void;
  const preview = new Promise<void>(resolve => { finish = resolve; });
  engine.previewSite = () => preview;
  try {
    await act("preview_site", { menu_id: 1, choice: 1 });
    await act("cancel_build", {}, false);
    await act("choose_site", { menu_id: 1, choice: 1 }, false);
    assert.equal((await director.forceChooseSite(1)).ok, false);
    assert.equal((await director.forceCancelPlacement()).ok, false);
  } finally {
    finish();
  }
  await director.idle();
  await act("cancel_build", {});
  assert.deepEqual(engine.commits, []);
});

test("a failed preview re-prompts the same menu after cleanup without duplicating the force", async t => {
  const { srv, director, engine, act } = await fixture(t);
  await act("start_build", { category: "gentle_ride", item_number: 1 });
  const force = (f: RecordedNeuroFrame) => f.command === "actions/force";
  const first = await srv.waitForFrame(force);
  await director.idle();
  engine.previewSite = async () => { throw new Error("camera obstructed"); };
  const from = srv.frames.length;
  await act("preview_site", { menu_id: 1, choice: 1 });
  const retry = await srv.waitForFrame(force, from);
  assert.deepEqual(retry.data, first.data);
  assert.ok(srv.frames.slice(from, srv.frames.indexOf(retry)).some(f =>
    f.command === "context" && String(f.data?.message).includes("camera obstructed")));
  await act("inspect_park", { topic: "rides" });
  await director.idle();
  await act("cancel_build", {});
  await srv.waitForReady(from);
  assert.deepEqual(srv.frames.slice(from).filter(f => force(f) || isReady(f)).map(isReady), [false, true]);
});

test("independent park writes queue in order, conflicts fail promptly and exceptions release reservations", async t => {
  const { director, engine, act, gate, release, srv } = await fixture(t);
  engine.updateRide = async () => {
    await gate;
    throw new Error("motor failed");
  };
  await act("update_ride", { ride_id: 1, status: "open" });
  await act("service_ride", { ride_id: 1, action: "inspection", minutes: 10 }, false);
  await act("demolish_ride", { ride_id: 1 }, false);
  assert.match(await act("manage_staff", { action: "hire_mechanic" }), /Wait for done #q4/);
  await act("manage_finances", { research_funding: 2 }, false);
  assert.deepEqual(engine.staffActions, []);
  release();
  await director.idle();
  await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("manage_staff done #q4"));
  const ready = await srv.waitForFrame(isReady);
  assert.equal(ready.data?.silent, false);
  assert.equal(srv.frames.filter(isReady).length, 1);
  assert.deepEqual(engine.staffActions, ["hire_mechanic"]);
  await act("demolish_ride", { ride_id: 1 });
});

test("queued work respects permission changes before execution", async t => {
  const { srv, director, engine, act, settings, gate, release } = await fixture(t);
  engine.updateRide = async () => {
    await gate;
    return { ok: true, message: "Updated ride." };
  };
  await act("update_ride", { ride_id: 1, status: "open" });
  await act("guest_action", { guest_id: 10, action: "move_to_zone", zone_id: 1 });
  await settings.update({ chaosEnabled: false });
  release();
  await director.idle();
  await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Skipped guest_action"));
  assert.deepEqual(engine.guestActions, []);
});

test("a rejected answer or unrelated action cannot release a forced choice", async t => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}` });
  t.after(async () => { neuro.close(); await srv.close(); });
  neuro.onAction(call => neuro.sendActionResult(call.id, call.id !== "bad", "reply"));
  const prompt = { actionNames: ["add_element"], state: "options", query: "step 7" };
  neuro.forceActions(prompt);
  await neuro.connect();
  await srv.waitForFrame(f => f.command === "actions/force");
  for (const [id, name] of [["bad", "add_element"], ["read", "inspect_park"]] as const) {
    srv.sendAction(id, name, {});
    await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id);
    assert.equal(neuro.hasActiveForce(), true);
    neuro.forceActions(prompt);
  }
  srv.sendAction("retry", "add_element", {});
  await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "retry");
  assert.equal(neuro.hasActiveForce(), false);
  neuro.forceActions({ ...prompt, query: "step 8" });
  await srv.waitForFrame(f => f.command === "actions/force" && f.data?.query === "step 8");
  assert.deepEqual(srv.frames.filter(f => f.command === "actions/force").map(f => f.data?.query), ["step 7", "step 8"]);
});

function isReady(frame: { command: string; data?: Record<string, unknown> }): boolean {
  return frame.command === "context" && String(frame.data?.message).startsWith("Motor ready. Queue empty.");
}

test("readiness waits for motor cleanup and coalesces overlapping reports", async t => {
  let finish!: () => void;
  const cleanup = new Promise<void>(resolve => { finish = resolve; });
  const motor = { busy: true, whenIdle: () => cleanup };
  const { srv, director, act } = await fixture(t, motor);
  await act("manage_staff", { action: "hire_mechanic" });
  await director.idle();
  await act("inspect_park", { topic: "rides" });
  await director.idle();
  await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Rides"));
  assert.equal(srv.frames.some(isReady), false);
  motor.busy = false;
  finish();
  await srv.waitForFrame(isReady);
  const next = srv.frames.length;
  await act("inspect_park", { topic: "rides" });
  await srv.waitForFrame(isReady, next);
  assert.equal(srv.frames.filter(isReady).length, 2);
});

test("a forced event crossing a park edit waits behind it and prompts once", async t => {
  const { engine, director, srv, act, gate, release } = await fixture(t);
  engine.world = makeRainWorld();
  await director.checkWorldTriggers();
  await srv.waitForFrame(f => f.command === "actions/force");
  engine.updateRide = async () => {
    await gate;
    return { ok: true, message: "Updated ride." };
  };
  await act("update_ride", { ride_id: 1, status: "open" });
  await act("resolve_event", { event_id: director.getActiveCrisis()!.eventId, choice: 1 });
  await act("manage_staff", { action: "hire_handyman" }, false);
  assert.equal(director.getActiveCrisis(), null);
  assert.deepEqual(engine.crisisResolutions, []);
  release();
  await srv.waitForFrame(isReady);
  assert.deepEqual(engine.crisisResolutions, [{ kind: "rain", choice: 1 }]);
  assert.equal(srv.frames.filter(isReady).length, 1);
});

test("an event answer waits behind exclusive furnishing without retrying or running the default", async t => {
  const { engine, director, srv, act, gate, release } = await fixture(t);
  engine.world = makeRainWorld();
  await director.checkWorldTriggers();
  await srv.waitForFrame(f => f.command === "actions/force");
  engine.furnishArea = async () => {
    await gate;
    return { ok: true, message: "Finished furnishing." };
  };
  await act("furnish_area", { target_type: "whole_park", item: "benches_and_bins" });
  const event_id = director.getActiveCrisis()!.eventId;
  await act("resolve_event", { event_id: event_id + 1, choice: 2 }, false);
  await act("resolve_event", { event_id, choice: 2 });
  assert.equal(director.getActiveCrisis(), null);
  assert.deepEqual(engine.crisisResolutions, []);
  await act("resolve_event", { event_id, choice: 2 }, false);
  release();
  await srv.waitForFrame(isReady);
  assert.deepEqual(engine.crisisResolutions, [{ kind: "rain", choice: 2 }]);
  assert.equal(srv.frames.filter(isReady).length, 1);
});

test("an abandoned event cannot block the next placement force or replay the default", async t => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({
    wsUrl: `ws://127.0.0.1:${srv.port}`, staleForceGraceMs: 200, reconnectDelayMs: 10,
  });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { crisisTimeoutMs: 100 });
  t.after(async () => { director.stop(); neuro.close(); await srv.close(); });
  await director.start();
  engine.world = makeRainWorld();
  await director.checkWorldTriggers();
  await srv.waitForFrame(f => f.command === "actions/force");
  srv.sendAction("bad", "resolve_event", { event_id: 999, choice: 1 });
  await srv.waitForFrame(f => f.command === "action/result" && f.data?.success === false);
  await srv.waitForFrame(isReady);
  const from = srv.frames.length;
  srv.sendAction("build", "start_build", { category: "gentle_ride", item_number: 1 });
  await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === "build" && f.data.success === true);
  await director.idle();
  assert.ok(director.getActiveMenu());
  await srv.waitForFrame(f => f.command === "startup", from);
  await srv.waitForFrame(f => f.command === "actions/force" && String(f.data?.query).includes("Choose a site"), from);
  assert.deepEqual(srv.frames.filter(f => ["startup", "actions/force"].includes(f.command)).map(f => f.command),
    ["startup", "actions/force", "startup", "actions/force"]);
  srv.sendAction("cancel", "cancel_build", {});
  await srv.waitForFrame(isReady, from);
  assert.equal(neuro.hasActiveForce(), false);
  assert.deepEqual(engine.crisisResolutions, [{ kind: "rain", choice: 1 }]);
});

test("a queued event cannot overwrite a placement menu opened by the preceding search", async t => {
  const { engine, director, srv, act, gate, release } = await fixture(t);
  engine.world = makeRainWorld();
  await director.checkWorldTriggers();
  await srv.waitForFrame(f => f.command === "actions/force");
  const scan = engine.proposeSites.bind(engine);
  engine.proposeSites = async (...args) => {
    await gate;
    return scan(...args);
  };
  await act("start_build", { category: "gentle_ride", item_number: 1 });
  await act("resolve_event", { event_id: director.getActiveCrisis()!.eventId, choice: 1 });
  release();
  await director.idle();
  await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes("Skipped event #"));
  assert.deepEqual(engine.crisisResolutions, []);
  assert.equal(director.getActiveMenu()?.menuId, 1);
  await act("cancel_build", {});
  await srv.waitForFrame(isReady);
});

test("breakdown and objective alerts inform a busy worker without prompting competing commands", async t => {
  const { director, engine, srv, act, gate, release } = await fixture(t);
  engine.furnishArea = async () => {
    await gate;
    return { ok: true, message: "Furnished." };
  };
  await act("furnish_area", { target_type: "whole_park", item: "bins" });
  const from = srv.frames.length;
  await director.handlePluginEvent({
    v: PROTOCOL_VERSION, type: "evt", event: "ride_breakdown",
    payload: { rideId: 6, breakdownReason: "brakes" },
  });
  engine.world = makeStubWorld();
  engine.world.snapshot.rating = 590;
  await director.checkWorldTriggers();
  for (const text of ["Ride #6 broke down", "Rating fell below"]) {
    const f = await srv.waitForFrame(f => f.command === "context" && String(f.data?.message).includes(text), from);
    assert.equal(f.data?.silent, true);
  }
  assert.equal(director.getActiveCrisis(), null);
  release();
  await srv.waitForReady(from);
  assert.deepEqual(srv.frames.slice(from).filter(f => f.command === "actions/force" ||
    (f.command === "context" && !f.data?.silent)).map(isReady), [true]);
});

test("cleanup and dispatch wait for each other but conflict with staff changes and duplicates", async t => {
  const { director, engine, act, gate, release, srv } = await fixture(t);
  const staff = engine.manageStaff.bind(engine);
  engine.manageStaff = async args => {
    await gate;
    return staff(args);
  };
  const dispatch = { action: "dispatch_mechanic", ride_id: 6 };
  const clean = { action: "clean_litter", zone_id: 14 };
  await act("manage_staff", dispatch);
  await act("manage_staff", dispatch, false);
  await act("manage_staff", { action: "fire", staff_id: 4 }, false);
  await act("manage_staff", clean);
  assert.deepEqual(engine.staffActions, []);
  release();
  await director.idle();
  await srv.waitForFrame(isReady);
  assert.deepEqual(engine.staffActions, ["dispatch_mechanic", "clean_litter"]);
  assert.equal(srv.frames.filter(isReady).length, 1);
});

test("a token refresh waits for motor cleanup and precedes the single ready prompt", async t => {
  let finish!: () => void;
  const cleanup = new Promise<void>(resolve => { finish = resolve; });
  const motor = { busy: true, whenIdle: () => cleanup };
  const { srv, director, act, neuro } = await fixture(t, motor, 200);
  const brief = (f: RecordedNeuroFrame) => f.command === "context" && String(f.data?.message).startsWith("Park:");
  await srv.waitForFrame(brief);
  await act("inspect_park", { topic: "rides" });
  neuro.sendContext("x".repeat(1600));
  await director.idle();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(director.getTokenUsage().sinceBrief >= 400);
  assert.equal(srv.frames.filter(brief).length, 1);
  motor.busy = false;
  finish();
  await srv.waitForReady(0);
  const messages = srv.frames.filter(f => brief(f) || isReady(f));
  assert.deepEqual(messages.map(f => f.data?.silent), [false, true, false]);
  assert.ok(director.getTokenUsage().sinceBrief < 200);
});

test("zero disables periodic refresh without disabling usage measurement", async t => {
  const { director, neuro } = await fixture(t, undefined, 0);
  neuro.sendContext("x".repeat(40_000));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(director.getTokenUsage().sinceBrief, 10_000);
});

test("rain needs a kiosk below $20 at offer and execution", async t => {
  const { engine, director, act } = await fixture(t);
  engine.world = makeStubWorld("rain");
  await director.checkWorldTriggers();
  assert.equal(director.getActiveCrisis(), null);
  engine.world = makeRainWorld();
  const kiosk = engine.world.rides.at(-1)!;
  kiosk.price[1] = 200;
  await director.checkWorldTriggers();
  assert.equal(director.getActiveCrisis(), null);
  kiosk.price[1] = 40;
  await director.checkWorldTriggers();
  const crisis = director.getActiveCrisis()!;
  assert.equal(crisis.kind, "rain");
  engine.world.rides.pop();
  await act("resolve_event", { event_id: crisis.eventId, choice: 1 });
  await director.idle();
  assert.deepEqual(engine.crisisResolutions, []);
});

for (const change of ["cleared", "recovered", "unchanged", "covered", "mild", "worsened"]) {
  test("low rating hiring decision when sanitation or rating is " + change, async t => {
    const { engine, director, act } = await fixture(t);
    const w = engine.world;
    w.snapshot.rating = 390;
    w.sanitation = { persistent: change === "mild" ? 40 : 41,
      unassigned: ["covered", "worsened"].includes(change) ? 0 : 3, hotspots: [], workers: new Map() };
    await director.checkWorldTriggers();
    const crisis = director.getActiveCrisis()!;
    assert.equal(crisis.kind, "low_rating");
    assert.equal(crisis.defaultChoice, 2);
    assert.equal(crisis.options[0].label.includes("Hire"), !["covered","mild","worsened"].includes(change));
    if (change === "cleared") w.sanitation.persistent = 10;
    if (change === "worsened") w.sanitation.unassigned = 4;
    if (change === "recovered") w.snapshot.rating = 850;
    await act("resolve_event", { event_id: crisis.eventId, choice: 1 });
    await director.idle();
    assert.deepEqual(engine.crisisResolutions, change === "unchanged" ? [{ kind: "low_rating", choice: 1 }] : []);
  });
}

test("ride draft outcome travels once with its choices and replays on reconnect", async t => {
  const { srv, engine, director, act } = await fixture(t);
  const message = "Section placed at height 64.";
  engine.commitSite = async () => ({ ok: true, message, rideDraft: {
    name: "Tower", rideId: 7, stepId: 2, history: ["section"], position: "64", choices: ["section", "undo", "scrap"],
  }});
  await act("start_build", { category: "gentle_ride", item_number: 1 });
  await director.idle();
  await act("choose_site", { menu_id: 1, choice: 1 });
  await director.idle();
  const draft = (f: RecordedNeuroFrame) => f.command === "actions/force" && String(f.data?.state).includes(message);
  const original = await srv.waitForFrame(draft);
  assert.doesNotMatch(String(original.data?.query), /auto/);
  assert.equal(srv.frames.filter(f => f.command === "context" && f.data?.message === message).length, 0);
  const offset = srv.frames.length;
  srv.dropAllClients();
  const replay = await srv.waitForFrame(draft, offset);
  assert.equal(replay.data?.state, original.data?.state);
  assert.equal(srv.frames.slice(offset).filter(draft).length, 1);
});

test("reconnect during a patrol resumes with one current hint and the queue drains once", async t => {
  const { engine, srv, act, gate, release, director } = await fixture(t);
  const client = {} as Parameters<ParkWork["run"]>[0];
  engine.manageStaff = () => engine.work.run(client, "Patrol", async () => {
    engine.work.checkpoint("Stroke 12");
    await gate;
    return { ok: true, message: "Painted patrol." };
  });
  await act("manage_staff", { action: "rebalance_cleaners" });
  await act("update_ride", { ride_id: 1, status: "open" });
  const offset = srv.frames.length;
  srv.dropAllClients();
  const hint = (f: RecordedNeuroFrame) => f.command === "context" && String(f.data?.message).includes("Use stop_work");
  const resumed = await srv.waitForFrame(hint, offset);
  assert.match(String(resumed.data?.message), /Stroke 12/);
  assert.equal(srv.frames.slice(offset).some(isReady), false);
  release();
  await director.idle();
  await srv.waitForFrame(isReady, offset);
  assert.equal(srv.frames.slice(offset).filter(hint).length, 1);
  assert.equal(srv.frames.slice(offset).filter(isReady).length, 1);
});

test("Gary startup requests the catalog once and subsequent re-registration still works", async t => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}` });
  t.after(async () => { neuro.close(); await srv.close(); });
  neuro.setActions([{ name: "inspect_park", description: "Inspect" }]);
  const connected = Promise.all([neuro.connect(), neuro.connect()]);
  await srv.waitForFrame(f => f.command === "startup");
  srv.sendRaw({ command: "startup" });
  srv.sendRaw({ command: "actions/reregister_all" });
  await connected;
  neuro.sendContext("Ready", false);
  await srv.waitForFrame(f => f.command === "context");
  assert.deepEqual(srv.frames.map(f => f.command), ["startup", "actions/register", "context"]);
  const start = srv.frames.length;
  srv.sendRaw({ command: "actions/reregister_all" });
  await srv.waitForFrame(f => f.command === "actions/register", start);
});

test("a pending construction repair replaces motor readiness with one manage_paths force", async t => {
  const { srv, engine, act, director } = await fixture(t);
  let pending = true;
  Object.assign(engine, { repairPrompt() {
    if (!pending) return;
    pending = false;
    return 'Disconnected paths. Use manage_paths(action="reconnect", id="repair-1").';
  } });
  const start = srv.frames.length;
  await act("manage_staff", { action:"hire_mechanic" });
  await director.idle();
  const frame = await srv.waitForFrame(f => f.command === "actions/force", start);
  assert.deepEqual(frame.data?.action_names, ["manage_paths"]);
  assert.match(String(frame.data?.state), /repair-1/);
  assert.equal(srv.frames.slice(start).some(isReady),false);
});

test("Lucky Lake finish is reported before coalesced upkeep, danger yields once after tool release", {timeout: 10000}, async t => {
  const { engine, srv, act, gate, release, director } = await fixture(t);
  const finish = engine.finishCoaster.bind(engine);
  engine.finishCoaster = async opts => {
    const result = await finish(opts);
    engine.work.deferPatrols!();
    engine.work.deferPatrols!();
    return result;
  };
  let passes = 0;
  let released = false;
  let signalStarted!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  engine.maintainPatrols = () => engine.work.run({} as Parameters<ParkWork["run"]>[0], "Painting", async () => {
    passes++;
    signalStarted();
    try {
      await gate;
      engine.work.checkpoint("next stroke");
      return "";
    } finally { released = true; }
  });
  await act("start_build", { category: "custom_coaster", item_number: 1 });
  await director.idle();
  await act("choose_site", { menu_id: 1, choice: 1 });
  await director.idle();
  const from = srv.frames.length;
  await act("finish_coaster", { name: "Lake", open_immediately: true });
  await srv.waitForFrame(isReady, from);
  assert.equal(passes, 0);
  const timing = director.getActionTimings().find(t => t.id === "q3")!;
  assert.ok(timing.acknowledged! <= timing.started! && timing.started! <= timing.confirmed! &&
    timing.confirmed! <= timing.reported! && timing.reported! <= timing.completed! &&
    timing.completed! <= timing.motorIdle! && timing.motorIdle! <= timing.prompted!);
  await started;
  engine.world.snapshot.scenario.objectiveType = "guestsAndRating";
  engine.world.snapshot.rating = 300;
  const offset = srv.frames.length;
  await director.checkWorldTriggers();
  await director.checkWorldTriggers();
  assert.equal(released, false);
  assert.equal(srv.frames.slice(offset).some(isReady), false);
  release();
  await srv.waitForFrame(isReady, offset);
  assert.equal(released, true);
  assert.equal(passes, 1);
  assert.equal(srv.frames.slice(offset).filter(isReady).length, 1);
  assert.equal(srv.frames.slice(from).filter(f => String(f.data?.message).includes("Finished & opened")).length, 1);
  assert.equal(engine.coasterEvents.filter(e => e.startsWith("finish:")).length, 1);
});

test("urgent cleanup waits for the current patrol gesture to release", async t => {
  const { engine, act, gate, release, director } = await fixture(t);
  const order: string[] = [];
  engine.manageStaff = opts => {
    if (opts.action !== "rebalance_cleaners") {
      order.push(opts.action);
      return Promise.resolve({ok:true,message:"Cleaned."});
    }
    return engine.work.run({} as Parameters<ParkWork["run"]>[0], "Painting", async () => {
      try {
        await gate;
        engine.work.checkpoint("next");
        order.push("continued");
        return {ok:true,message:"Finished."};
      } finally { order.push("released"); }
    }, "cleaningPatrol");
  };
  await act("manage_staff", { action: "rebalance_cleaners" });
  await act("manage_staff", { action: "clean_litter" });
  assert.deepEqual(order, []);
  release();
  await director.idle();
  assert.deepEqual(order, ["released", "clean_litter"]);
});

test("dispatch preempts automatic painting, which replans once and drains silently", {timeout: 10000}, async t => {
  const { engine, act, gate, release, director, srv } = await fixture(t);
  let began!: () => void, resumed!: () => void;
  const painting = new Promise<void>(resolve => { began = resolve; });
  const retry = new Promise<void>(resolve => { resumed = resolve; });
  const order: string[] = [];
  engine.maintainPatrols = () => engine.work.run({} as Parameters<ParkWork["run"]>[0], "Painting", async () => {
    if (order.length) {
      order.push("replan");
      resumed();
      return "";
    }
    order.push("start");
    began();
    try {
      await gate;
      engine.work.checkpoint("next stroke");
      order.push("stale");
    } finally { order.push("released"); }
    return "";
  });
  engine.manageStaff = async opts => {
    order.push(opts.action);
    return { ok: true, message: "Dispatched." };
  };
  engine.work.deferPatrols!();
  await director.checkWorldTriggers();
  await painting;
  await act("manage_staff", { action: "dispatch_mechanic", ride_id: 6 });
  assert.deepEqual(order, ["start"]);
  release();
  await srv.waitForFrame(isReady);
  await retry;
  await director.idle();
  assert.deepEqual(order, ["start", "released", "dispatch_mechanic", "replan"]);
  assert.equal(srv.frames.filter(isReady).length, 1);
});

test("hotspot help leaves other overloaded zones alone and has a park-wide cooldown", {timeout: 8000}, async t => {
  const { engine, director, srv } = await fixture(t);
  const w = engine.world;
  const zone = w.analysis.zones[0];
  w.analysis.zones.push({ ...zone, id: 2, centerX: 8, centerY: 8 });
  w.sanitation = { persistent: 15, unassigned: 0, workers: new Map(),
    hotspots: [1,2].map(id => ({ id, count: 8, old: 7, recurring: true, example: { x: 8, y: 8, z: 112 } })) };
  w.staff = [8, 20].map(x => ({ id:x, name:"Roamer", staffType:"handyman", patrolMode:"roam",
    x:x*32, y:8*32, z:112, orders:1 }));
  const drops: number[] = [];
  Object.assign(engine, { assistHotspot: async (id: number) => {
    drops.push(id);
    return "Temporary visit";
  } });
  await director.checkWorldTriggers();
  await srv.waitForFrame(f => f.data?.message === "Temporary visit");
  await director.idle();
  w.snapshot.date.ticksElapsed++;
  await director.checkWorldTriggers();
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.deepEqual(drops, [20]);
  assert.equal(srv.frames.some(isReady), false);
});

test("SDK clock repairs 4x, rejects unsupported levels and never releases an operator pause", async t => {
  const { director, act, engine, settings, srv } = await fixture(t);
  await act("set_game_speed", { multiplier: "4x" });
  await director.idle();
  assert.equal(engine.world.snapshot.gameSpeed, 3);
  assert.equal(settings.get().gameSpeed, 3);
  await act("set_game_speed", { multiplier: 3 }, false);
  await director.operatorPause(true);
  const offset = srv.frames.length;
  await act("set_game_speed", { multiplier: 1 });
  await director.idle();
  await srv.waitForFrame(f => String(f.data?.message).includes("paused externally"), offset);
  assert.equal(engine.world.snapshot.paused, true);
  assert.equal(engine.world.snapshot.gameSpeed, 3);
});

test("pause reminder wakes an idle SDK once and repeated pauses do not reset the backoff", async t => {
  const { director, act, srv } = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const reminder = (f: RecordedNeuroFrame) => f.command === "context" && String(f.data?.message).includes("Still paused");
  await act("set_game_speed", { multiplier: 0 });
  await director.idle();
  now += 30000;
  await director.refreshWorldSafe();
  assert.equal((await srv.waitForFrame(reminder)).data?.silent, false);
  await act("set_game_speed", { multiplier: 0 });
  await director.idle();
  now += 30000;
  await director.refreshWorldSafe();
  await act("set_game_speed", { multiplier: 2 });
  await director.idle();
  now += 60000;
  await director.refreshWorldSafe();
  assert.equal(srv.frames.filter(reminder).length, 1);
});

for (const keep_running of [true, false]) {
  test("custom coaster clock across failed edits, retry and scrap, keep_running=" + keep_running, async t => {
    const { director, act, engine, settings, srv } = await fixture(t);
    await settings.update({ autoPauseOnModal: keep_running });
    await act("start_build", { category: "custom_coaster", item_number: 1, keep_running });
    await director.idle();
    assert.equal(engine.world.snapshot.paused, !keep_running);
    await act("choose_site", { menu_id: 1, choice: 1 });
    await director.idle();
    assert.equal(engine.world.snapshot.paused, !keep_running);
    let during: boolean | undefined;
    engine.addCoasterElement = async () => {
      during = engine.world.snapshot.paused;
      throw new Error("Failed edit");
    };
    await act("add_element", { step_id: 1, choice: 1 });
    await director.idle();
    assert.equal(during, false);
    assert.equal(engine.world.snapshot.paused, !keep_running);
    await act("scrap_coaster", {});
    await director.idle();
    assert.equal(engine.world.snapshot.paused, false);
    assert.equal(srv.frames.some(f => String(f.data?.message).includes("Still paused")), false);
  });
}

test("operator can take over a draft pause and suppress reminders throughout the draft", async t => {
  const { director, act, engine, srv } = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await act("start_build", { category: "custom_coaster", item_number: 1 });
  await director.idle();
  assert.equal(engine.world.snapshot.paused, true);
  await director.operatorPause(true);
  now += 61000;
  await director.refreshWorldSafe();
  await act("cancel_build", {});
  await director.idle();
  assert.equal(engine.world.snapshot.paused, true);
  await act("set_game_speed", { multiplier: 1 });
  await director.idle();
  assert.equal(engine.world.snapshot.paused, true);
  await director.operatorPause(false);
  assert.equal(engine.world.snapshot.paused, false);
  assert.equal(srv.frames.some(f => String(f.data?.message).includes("Still paused")), false);
});

test("a site commit releases an SDK pause and hands the clock to the coaster builder", async t => {
  const { director, act, engine } = await fixture(t);
  const commit = engine.commitSite.bind(engine);
  let during: boolean | undefined;
  engine.commitSite = async (...args) => {
    during = engine.world.snapshot.paused;
    return commit(...args);
  };
  await act("set_game_speed", { multiplier: 0 });
  await director.idle();
  await act("start_build", { category: "custom_coaster", item_number: 1 });
  await director.idle();
  await act("choose_site", { menu_id: 1, choice: 1 });
  await director.idle();
  assert.equal(during, false);
  assert.equal(engine.world.snapshot.paused, true);
  await act("finish_coaster", { name: "Seconds", open_immediately: true });
  await director.idle();
  assert.equal(engine.world.snapshot.paused, false);
});

test("patrol protection ends with the requested job and still honors stop_work", async t => {
  const { director, engine, act, gate, release, srv } = await fixture(t);
  const client = {} as Parameters<ParkWork["run"]>[0];
  const work = engine.work;
  let finished = false;
  engine.manageStaff = () => work.run(client, "Updating patrols", async () => {
    await gate;
    work.checkpoint("next stroke");
    finished = true;
    return { ok: true, message: "Updated routes." };
  }, "cleaningPatrol");
  await act("manage_staff", { action: "rebalance_cleaners" });
  engine.world.sanitation = { persistent: 49, unassigned: 2, workers: new Map(), hotspots: [] };
  await director.checkWorldTriggers();
  await act("stop_work", {});
  release();
  await director.idle();
  await srv.waitForReady(0);
  assert.equal(finished, false);
  assert.equal(srv.frames.some(f => String(f.data?.message).includes("Maintenance interrupted")), false);
  await work.run(client, "Area maintenance", async () => {
    engine.world.snapshot.rating = 350;
    await director.checkWorldTriggers();
    assert.throws(() => work.checkpoint("next edit"), /Stopped at Area maintenance/);
  });
});
