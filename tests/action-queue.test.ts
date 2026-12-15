import assert from "node:assert/strict";
import test from "node:test";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeStubWorld } from "./helpers/stub-engine.ts";

async function fixture(t: test.TestContext, motor?: { busy: boolean; whenIdle(): Promise<void> }) {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}` });
  const engine = new StubDirectorEngine();
  const settings = new SettingsStore({ chaosEnabled: true });
  const director = new ParkDirector(neuro, engine, { settings, motor, maxPendingActions: 2 });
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
  return { srv, director, engine, act, gate, release, settings };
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
  engine.world = makeStubWorld("rain");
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
