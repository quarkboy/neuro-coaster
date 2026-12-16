import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { AdCampaignType, ClearableItemFlag, MOTOR_WINDOW_KINDS, PeepPickupType, RideMode, RideSetAppearanceType, RideSetSetting, TrackElemType, TrackPlaceFlag, type EngineActionCall, type MotorWindowKind } from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import type { BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";
import { PresenceDirector } from "../packages/orchestrator/src/director/presence-director.ts";
import type { DirectorWorldView } from "../packages/orchestrator/src/world/world-view.ts";
import { Choreographer } from "../packages/orchestrator/src/motor/choreographer.ts";
import { findControl, renderWindowAudit, unexposedSettings, WINDOW_SPECS } from "../packages/orchestrator/src/motor/controls.ts";
import { rideFlows } from "../packages/orchestrator/src/motor/management-rides.ts";
import { MotorEngine } from "../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../packages/orchestrator/src/motor/motor-stage.ts";
import { moneyText, UiManagement } from "../packages/orchestrator/src/motor/ui-management.ts";
import { UiOperator } from "../packages/orchestrator/src/motor/ui-operator.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { FakeGame } from "./helpers/fake-game.ts";

const ROOT = path.join(import.meta.dirname, "..");

/** A game, a motor on top of it at a brisk speed, and the management flows. */
async function setup(speed = 40): Promise<{ game: FakeGame; engine: MotorEngine; management: UiManagement; notes: string[] }> {
  const game = new FakeGame();
  const engine = new MotorEngine({ client: game, getSpeed: () => speed, rng: () => 0.5 });
  await engine.init();
  const notes: string[] = [];
  const management = new UiManagement(new UiOperator(engine, new Choreographer(engine, () => 0.5)), game, (m) => notes.push(m));
  return { game, engine, management, notes };
}

function call(action: string, args: Record<string, unknown>): EngineActionCall {
  return { action, args };
}

test("a ride is repriced by clicking it in the park and stepping the price arrows", async () => {
  const { game, management, notes } = await setup();
  game.rides.push({ id: 3, name: "Twister", price: [20, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });

  const res = await management.perform([call("ridesetprice", { ride: 3, price: 23, isPrimaryPrice: true })], false);
  assert.deepEqual(res.results.map((r) => r.ok), [true]);
  assert.equal(game.rides[0].price[0], 23);
  // Three real clicks on the arrow, each one the game's own action; nothing went the direct way.
  assert.deepEqual(game.logged(), ["ridesetprice", "ridesetprice", "ridesetprice"]);
  assert.deepEqual(game.direct, []);
  assert.deepEqual(game.clicks, ["ride.tab_9", "ride.primary_price_increase", "ride.primary_price_increase", "ride.primary_price_increase"]);
  assert.equal(game.isOpen("ride_list"), false, "the ride was found in the park, not in the list");
  assert.equal(game.captured, true);

  // The window stays for the rest of the scene and is closed by its X at the end.
  assert.equal(game.isOpen("ride", 3), true);
  await management.settle();
  assert.equal(game.isOpen("ride", 3), false);
  assert.equal(game.clicks.at(-1), "ride.close");
  assert.equal(game.captured, false);
  assert.deepEqual(notes, []);
});

test("a big price change is typed into the prompt, and a ride that cannot be clicked is found in the list", async () => {
  const { game, management } = await setup();
  game.rides.push({ id: 1, name: "Carousel", price: [10, 0], status: 1, at: { x: 500, y: 200, z: 0 }, listPage: 0 });
  game.rides.push({ id: 7, name: "Burger Bar", price: [15, 0], status: 1, at: null, listPage: 1 });

  const res = await management.perform([call("ridesetprice", { ride: 7, price: 65, isPrimaryPrice: true })], false);
  assert.equal(res.results[0]?.ok, true);
  assert.equal(game.rides[1].price[0], 65);
  assert.deepEqual(game.logged(), ["ridesetprice"]);
  assert.deepEqual(game.clicks, [
    "top_toolbar.rides",
    "ride_list.tab_2",
    "ride_list.row",
    "ride.tab_9",
    "ride.primary_price",
    "text_input.ok",
  ]);
  // Typed a key at a time, after clearing what was there.
  assert.deepEqual(game.typed, ["", "6", "6.", "6.5", "6.50"]);
  assert.equal(moneyText(65), "6.50");

  await management.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("status, rename and demolish go through the ride window and its prompts", async () => {
  const { game, management } = await setup();
  game.rides.push({ id: 2, name: "Old Name", price: [10, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });

  const res = await management.perform(
    [call("ridesetname", { ride: 2, name: "Vedal's Folly" }), call("ridesetstatus", { ride: 2, status: 0 })],
    false,
  );
  assert.deepEqual(res.results.map((r) => r.ok), [true, true]);
  assert.equal(res.completedCount, 2);
  assert.equal(game.rides[0].name, "Vedal's Folly");
  assert.equal(game.rides[0].status, 0);
  assert.deepEqual(game.clicks, ["ride.rename", "text_input.ok", "ride.close_light"]);
  assert.equal(game.typed.at(-1), "Vedal's Folly");

  const gone = await management.perform([call("ridedemolish", { ride: 2, modifyType: 0 })], true);
  assert.equal(gone.results[0]?.ok, true);
  assert.deepEqual(game.rides, []);
  assert.deepEqual(game.clicks.slice(-2), ["ride.demolish", "ride_prompt.confirm"]);
  assert.deepEqual(game.direct, []);
  await management.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("hiring a handyman unticks mowing, and reassigned patrol zones are lit up for a moment", async () => {
  const { game, management } = await setup();

  const hired = await management.perform([call("staffhire", { autoPosition: true, staffType: 0, costumeIndex: 0, staffOrders: 7 })], true);
  assert.equal(hired.results[0]?.ok, true);
  assert.equal(hired.results[0]?.cost, 500);
  const id = hired.results[0]?.data?.peep as number;
  assert.equal(game.staff.length, 1);
  assert.equal(game.staff[0].id, id);
  // The game hired with its own default (mowing on); the Orders page was used to match the plan.
  assert.equal(game.staff[0].orders, 7);
  assert.deepEqual(game.clicks, ["top_toolbar.staff", "staff_list.hire", "staff.tab_2", "staff.checkbox_4"]);

  // What the engine sends next: orders that already hold (no window needed) and patrol areas.
  const zones = await management.perform(
    [
      call("staffsetorders", { id, staffOrders: 7 }),
      call("staffsetpatrolarea", { id, x1: 32, y1: 32, x2: 32, y2: 32, mode: 2 }),
      call("staffsetpatrolarea", { id, x1: 64, y1: 64, x2: 320, y2: 320, mode: 0 }),
    ],
    false,
  );
  assert.equal(zones.completedCount, 3);
  assert.deepEqual(game.direct.map((c) => c.action), ["staffsetorders", "staffsetpatrolarea", "staffsetpatrolarea"]);
  // Switched on, then off again, so its tool does not swallow a later click.
  assert.deepEqual(game.clicks.slice(-2), ["staff_list.show_patrol_area", "staff_list.show_patrol_area"]);
  assert.equal(game.clicks.filter((c) => c === "staff_list.show_patrol_area").length, 2);

  await management.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("a mechanic is fired from their own window, found through the staff list", async () => {
  const { game, management } = await setup();
  game.staff.push({ id: 11, name: "Handyman 1", type: 0, orders: 7 }, { id: 12, name: "Mechanic 1", type: 1, orders: 3 });

  const res = await management.perform([call("stafffire", { id: 12 })], true);
  assert.equal(res.results[0]?.ok, true);
  assert.deepEqual(game.staff.map((s) => s.id), [11]);
  assert.deepEqual(game.clicks, ["top_toolbar.staff", "staff_list.tab_2", "staff_list.row", "staff.fire", "staff_fire_prompt.confirm"]);

  // Orders that differ are changed on the Orders page, one checkbox per order.
  const orders = await management.perform([call("staffsetorders", { id: 11, staffOrders: 0b1101 })], true);
  assert.equal(orders.results[0]?.ok, true);
  assert.equal(game.staff[0].orders, 0b1101);
  assert.deepEqual(game.clicks.slice(-5), ["staff_list.tab_1", "staff_list.row", "staff.tab_2", "staff.checkbox_2", "staff.checkbox_4"]);
  await management.settle();
});

test("stopping research preserves mixed priorities through the funding dropdown", async () => {
  const { game, management } = await setup();
  const priorities = game.research.priorities = 0b0100100;
  const result = await management.perform([call("parksetresearchfunding", { priorities, fundingAmount: 0 })], false);
  assert.ok(result.results[0]?.ok);
  assert.deepEqual(game.research, { priorities, funding: 0 });
  assert.ok(game.clicks.includes("dropdown.None"));
  assert.deepEqual(game.direct, []);
});

test("loan, entrance fee, research and marketing are set in their windows", async () => {
  const { game, management } = await setup();

  const res = await management.perform(
    [
      call("parksetloan", { value: 130_000 }),
      call("parksetentrancefee", { value: 120 }),
      call("parksetresearchfunding", { priorities: 1 << 2, fundingAmount: 3 }),
      call("parkmarketing", { type: 4, item: 0, duration: 4 }),
    ],
    false,
  );
  assert.deepEqual(res.results.map((r) => r.ok), [true, true, true, true]);
  assert.equal(game.loan, 130_000);
  assert.equal(game.entranceFee, 120);
  assert.deepEqual(game.research, { funding: 3, priorities: 1 << 2 });
  assert.deepEqual(game.campaigns, [{ type: 4, weeks: 4 }]);
  assert.deepEqual(game.direct, []);

  assert.deepEqual(game.clicks.slice(0, 4), ["top_toolbar.finances", "finances.loan_increase", "finances.loan_increase", "finances.loan_increase"]);
  assert.ok(game.clicks.includes("dropdown.Maximum"), "the funding level is picked from its dropdown");
  // Six of the seven priorities were ticked and are cleared, one stays.
  assert.equal(game.clicks.filter((c) => c.startsWith("research.priority_")).length, 6);
  assert.deepEqual(game.clicks.slice(-5), [
    "finances.tab_5",
    "finances.campaign_5",
    "new_campaign.weeks_increase",
    "new_campaign.weeks_increase",
    "new_campaign.start",
  ]);

  await management.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("what the windows cannot do is done directly, and a refusal is reported as the game gave it", async () => {
  const { game, management, notes } = await setup();
  game.rides.push({ id: 4, name: "Free Ride", price: [0, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });
  game.ridePricesEditable = false;
  game.campaigns.push({ type: 0, weeks: 2 });

  const res = await management.perform(
    [
      // The price arrows are disabled: the planned action runs directly instead.
      call("ridesetprice", { ride: 4, price: 5, isPrimaryPrice: true }),
      // A campaign that is already running has no button.
      call("parkmarketing", { type: 0, item: 0, duration: 2 }),
      // No flow at all for this one.
      call("parksetparameter", { parameter: 0, value: 0 }),
      // The loan arrow works, and the game says no.
      call("parksetloan", { value: 330_000 }),
    ],
    false,
  );
  assert.deepEqual(res.results.map((r) => r.ok), [true, false, true, false]);
  assert.deepEqual(game.direct.map((c) => c.action), ["ridesetprice", "parkmarketing", "parksetparameter", "parksetloan"]);
  assert.equal(game.rides[0].price[0], 5);
  assert.deepEqual(notes, []);
  await management.settle();

  // 23 clicks would be needed and the loan has no prompt to type into: direct as well.
  assert.equal(game.clicks.filter((c) => c === "finances.loan_increase").length, 0);
});

test("stopOnError ends the batch at the first refusal", async () => {
  const { game, management } = await setup();
  game.maxLoan = 110_000;
  const res = await management.perform([call("parksetloan", { value: 120_000 }), call("parksetentrancefee", { value: 110 })], true);
  // One click got the loan to the limit; the second was refused by the game.
  assert.deepEqual(res.results.map((r) => r.ok), [false]);
  assert.match(res.results[0]?.errorMessage ?? "", /refuses/);
  assert.equal(game.entranceFee, 100);
  await management.settle();
});

test("an abort in the middle of a flow leaves no window behind and gives the mouse back", async () => {
  const { game, management } = await setup(1);
  game.rides.push({ id: 3, name: "Twister", price: [20, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });
  const controller = new AbortController();
  const running = management.perform([call("ridesetprice", { ride: 3, price: 31, isPrimaryPrice: true })], false, controller.signal);
  // Let it get as far as the ride window, then pull the plug.
  for (let i = 0; i < 200 && !game.isOpen("ride", 3); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(game.isOpen("ride", 3), true);
  controller.abort(new Error("cancelled"));
  await assert.rejects(running, /cancelled/);
  assert.deepEqual(game.openKinds(), []);
  assert.equal(game.captured, false);
  assert.equal(game.rides[0].price[0], 20, "nothing was changed behind the viewer's back");
});

test("MotorStage clicks management actions through the windows, and bypasses them at speed 0 and on older builds", async () => {
  const run = async (speed: number, version: number): Promise<FakeGame> => {
    const game = new FakeGame();
    game.version = version;
    game.rides.push({ id: 3, name: "Twister", price: [20, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });
    const engine = new MotorEngine({ client: game, getSpeed: () => speed, rng: () => 0.5 });
    await engine.init();
    const client = { executeBatch: game.executeBatch.bind(game), setHighlight: async () => ({ ok: true }) } as unknown as IpcClient;
    Object.assign(client, {
      getRides: game.getRides.bind(game),
      getStaff: game.getStaff.bind(game),
      getSnapshot: game.getSnapshot.bind(game),
      getResearch: game.getResearch.bind(game),
      getGuestsSummary: game.getGuestsSummary.bind(game),
    });
    const stage = new MotorStage(client, engine, { rng: () => 0.5 });
    assert.equal(stage.canIdle(), true);
    const res = await stage.performActions([call("ridesetprice", { ride: 3, price: 22, isPrimaryPrice: true })], false);
    assert.equal(res.results[0]?.ok, true);
    assert.equal(game.rides[0].price[0], 22);
    await stage.settle();
    assert.equal(stage.canIdle(), true, "the hold is released");
    assert.deepEqual(game.openKinds(), []);
    return game;
  };

  const shown = await run(40, 3);
  assert.deepEqual(shown.direct, []);
  assert.equal(shown.clicks.filter((c) => c === "ride.primary_price_increase").length, 2);

  // motorSpeed 0 (bench, headless-like): one direct action, not a single motor request.
  const instant = await run(0, 3);
  assert.deepEqual(instant.direct.map((c) => c.action), ["ridesetprice"]);
  assert.equal(instant.count("motor_cursor"), 0);
  assert.equal(instant.count("motor_capture"), 0);

  // A patched build too old to have the management windows: direct as well.
  const older = await run(40, 2);
  assert.deepEqual(older.direct.map((c) => c.action), ["ridesetprice"]);
  assert.equal(older.count("motor_cursor"), 0);

  // A stage without the hook leaves the calls to the engine.
  assert.equal((new HeadlessStage() as { performActions?: unknown }).performActions, undefined);
});

test("PresenceDirector drifts and glances only while the cursor is free, and yields at once to real work", async () => {
  const game = new FakeGame();
  let speed = 40;
  const engine = new MotorEngine({ client: game, getSpeed: () => speed, rng: () => 0.5 });
  await engine.init();
  const stage = new HeadlessStage();
  const world = {
    rides: [{ id: 1, name: "Twister", status: "open", downtime: 0, stations: [{ x: 600, y: 300, z: 0 }] }],
    guests: { heatCells: [] },
  } as unknown as DirectorWorldView;
  let now = 0;
  let roll = 0.9;
  const presence = new PresenceDirector({ stage, motor: engine, getWorld: () => world, rng: () => roll, now: () => now });

  // Free: the drift is switched on once, not on every tick.
  assert.equal(await presence.tick(), "drifting");
  assert.equal(await presence.tick(), "drifting");
  assert.equal(game.count("motor_idle"), 1);
  assert.equal(game.idle.enabled, true);

  // A menu waiting for Neuro's answer is thinking time: still allowed.
  const releaseMenu = stage.hold("placement menu", "waiting");
  assert.equal(await presence.tick(), "drifting");
  // Something being carried out is not.
  const releaseBuild = stage.hold("build");
  assert.equal(await presence.tick(), "still");
  releaseBuild();
  releaseMenu();

  // Work that came and went ended the drift inside the game; it is started again.
  await engine.run((signal) => engine.moveCursor({ x: 300, y: 300 }, {}, signal));
  assert.equal(game.idle.enabled, false);
  assert.equal(await presence.tick(), "drifting");
  assert.equal(game.idle.enabled, true);

  // A glance moves the cursor over the ride and picks the drift up again there.
  now = 60_000;
  roll = 0;
  assert.equal(await presence.tick(), "glanced");
  assert.deepEqual(game.cursor, { x: 600, y: 300 });
  assert.equal(game.idle.enabled, true);

  // A glance in progress is dropped the moment a real task is queued.
  let aborted = false;
  const idle = engine.runIdle(async (signal) => {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        reject(signal.reason);
      });
      setTimeout(resolve, 2000);
    });
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const startedAt = Date.now();
  const real = engine.run(async () => "done");
  assert.equal(await real, "done");
  assert.equal(await idle, false);
  assert.equal(aborted, true);
  assert.ok(Date.now() - startedAt < 200, "real work did not wait for the idle task");
  // One that has not started yet is dropped as well.
  const late = engine.runIdle(async () => assert.fail("an idle task must not start once work is queued"));
  await engine.run(async () => {});
  assert.equal(await late, false);
  // And while work is queued, no idle task starts at all.
  const blocker = engine.run(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
  assert.equal(await engine.runIdle(async () => {}), false);
  await blocker;

  // Captured pointer or speed 0: nothing.
  await engine.capture(true);
  assert.equal(await presence.tick(), "still");
  await engine.capture(false);
  speed = 0;
  assert.equal(await presence.tick(), "still");
  presence.stop();
});

// --- The window audit --------------------------------------------------------

/** Function name in the patch -> window kind. */
const PATCH_TABLES: Record<string, MotorWindowKind> = {
  TopToolbar: "top_toolbar",
  Ride: "ride",
  RideList: "ride_list",
  RidePrompt: "ride_prompt",
  StaffList: "staff_list",
  Staff: "staff",
  StaffFirePrompt: "staff_fire_prompt",
  Finances: "finances",
  NewCampaign: "new_campaign",
  Research: "research",
  Park: "park",
  Guest: "guest",
  GuestList: "guest_list",
  TextInput: "text_input",
  NewRide: "construct_ride",
  TrackList: "track_list",
  TrackPlace: "track_place",
  RideConstruction: "ride_construction",
  Footpath: "footpath",
  Land: "land",
  Rights: "land_rights",
  Water: "water",
  ClearScenery: "clear_scenery",
  Scenery: "scenery",
  PatrolArea: "patrol_area",
  Sign: "sign",
  Map: "map",
  News: "news",
};

/** Widget keys per window kind, read out of the patch's key tables. */
function patchKeys(): Map<MotorWindowKind, Set<string>> {
  const patch = fs.readFileSync(path.join(ROOT, "openrct2", "patches", "0001-neuro-motor.patch"), "utf8");
  const tables = new Map<MotorWindowKind, Set<string>>();
  let current: Set<string> | null = null;
  for (const line of patch.split("\n")) {
    const start = /^\+\s*static std::span<const WidgetKey> (Sign|PatrolArea)Widgets\(\)$/.exec(line) ??
      /^\+\s*std::span<const NeuroMotor::WidgetKey> NeuroMotor(\w+)Widgets\(\)$/.exec(line);
    if (start) {
      const kind = PATCH_TABLES[start[1]];
      assert.ok(kind, `the patch has a key table for ${start[1]} that the audit does not know`);
      current = new Set();
      tables.set(kind, current);
      continue;
    }
    if (!current) continue;
    if (/^\+\s*return (?:kKeys|keys);/.test(line)) {
      current = null;
      continue;
    }
    for (const key of line.matchAll(/\{ "([a-z0-9_]+)",/g)) current.add(key[1]!);
  }
  return tables;
}

test("the control registry and the game patch name exactly the same widgets", () => {
  const tables = patchKeys();
  assert.equal(tables.size, Object.keys(PATCH_TABLES).length, "every key table of the patch was found");

  for (const spec of WINDOW_SPECS) {
    const inPatch = tables.get(spec.kind);
    assert.ok(inPatch, `${spec.kind} has a key table in the patch`);
    const inRegistry = new Set(spec.controls.map((c) => c.key));
    assert.equal(inRegistry.size, spec.controls.length, `${spec.kind} lists no key twice`);
    assert.deepEqual([...inRegistry].filter((k) => !inPatch.has(k)), [], `${spec.kind}: keys the patch does not have`);
    assert.deepEqual([...inPatch].filter((k) => !inRegistry.has(k)), [], `${spec.kind}: keys the audit does not describe`);
    for (const control of spec.controls) {
      if (control.page !== undefined) {
        assert.ok(spec.pages && control.page < spec.pages.length, `${spec.kind}.${control.key} is on a named page`);
      }
      if (control.partOf) assert.ok(inRegistry.has(control.partOf), `${spec.kind}.${control.key} belongs to a listed spinner`);
    }
  }
  // Every keyed window is described, and each is a kind the protocol knows.
  assert.deepEqual([...tables.keys()].filter((kind) => !WINDOW_SPECS.some((s) => s.kind === kind)), []);
  for (const spec of WINDOW_SPECS) assert.ok(MOTOR_WINDOW_KINDS.includes(spec.kind));
  // The only kinds without a table are the ones with nothing to name.
  const keyless = MOTOR_WINDOW_KINDS.filter((kind) => !WINDOW_SPECS.some((s) => s.kind === kind));
  assert.deepEqual([...keyless].sort(), ["dropdown", "error"]);
});

test("the audit says what Neuro can and cannot reach, and docs/window-audit.md is current", () => {
  // What the SDK exposes today is marked on the controls the flows click.
  assert.equal(findControl("ride", "primary_price")?.sdk, "update_ride.price_dollars");
  assert.equal(findControl("staff_list", "hire")?.sdk, "manage_staff.action=hire_*");
  assert.equal(findControl("finances", "loan")?.sdk, "manage_finances.loan_delta_dollars");
  assert.equal(findControl("park", "price")?.sdk, "manage_finances.park_entry_fee_dollars");

  for (const key of ["trains", "cars_per_train", "inspection_interval_dropdown"]) {
    assert.match(findControl("ride", key)?.sdk ?? "", /service_ride/);
  }
  assert.match(findControl("staff", "pickup")?.sdk ?? "", /clean_litter/);
  assert.equal(findControl("sign", "no_entry")?.action, "bannersetstyle");
  assert.doesNotMatch(findControl("sign", "remove_sign")?.action ?? "", /bannersetstyle/);
  assert.equal(findControl("scenery", "repaint")?.sdk, "decorate_area");
  assert.match(findControl("ride", "mode_dropdown")?.sdk ?? "", /tune_coaster/);
  assert.match(findControl("ride", "main_colour")?.sdk ?? "", /finish_coaster/);
  const gaps = unexposedSettings();
  const keysOf = (kind: MotorWindowKind): string[] => gaps.find((g) => g.window.kind === kind)?.controls.map((c) => c.key) ?? [];
  // Coded in the motor, waiting for an action: a few that matter.
  for (const key of ["randomise_vehicle_colours", "play_music", "simulate_light"]) {
    assert.ok(keysOf("ride").includes(key), `ride.${key} is listed as not exposed`);
  }
  assert.ok(keysOf("staff").includes("checkbox_4"));
  assert.match(findControl("new_campaign", "weeks")?.sdk ?? "", /campaign_weeks/);
  assert.match(findControl("finances", "campaign_6")?.sdk ?? "", /ride_ads/);
  assert.equal(findControl("research", "research_funding_dropdown")?.sdk, "manage_finances.research_funding");
  assert.ok(!keysOf("ride").includes("rename"), "exposed settings are not listed as gaps");
  assert.ok(!keysOf("ride").includes("trains_increase"), "a spinner is listed once, not three times");

  const doc = fs.readFileSync(path.join(ROOT, "docs", "window-audit.md"), "utf8");
  assert.equal(doc, renderWindowAudit() + "\n", "run `npm run audit:windows`");
});

test("LiveDirectorEngine tidies the stage after any management action, also one run outside a scene", async () => {
  const { LiveDirectorEngine } = await import("../packages/orchestrator/src/director/live-engine.ts");
  const { SceneRunner } = await import("../packages/orchestrator/src/director/live/context.ts");
  const log: string[] = [];
  class WatchedStage extends HeadlessStage {
    override hold(reason: string, kind?: "scripted" | "waiting"): () => void {
      log.push(`hold ${reason}`);
      const release = super.hold(reason, kind);
      return () => {
        log.push("release");
        release();
      };
    }
    async performActions(calls: EngineActionCall[]) {
      log.push(`perform ${calls.map((c) => c.action).join(",")}`);
      return { results: calls.map(() => ({ ok: true, error: 0, cost: 0 })), completedCount: calls.length };
    }
    async settle(): Promise<void> {
      log.push("settle");
    }
  }
  const stage = new WatchedStage();
  const engine = new LiveDirectorEngine({ client: {getStaff: async () => []} as unknown as IpcClient, world: {} as never, stage, tracksDir: "" });
  const scenes = new SceneRunner({} as IpcClient, stage);
  const act = scenes.act.bind(scenes);

  // The patrol rebalance after a build is such a call: the staff list must not stay open after it.
  await act([call("staffsetpatrolarea", { id: 1 })]);
  assert.deepEqual(log, ["hold management", "perform staffsetpatrolarea", "settle", "release"]);

  // Inside a scene several actions share its one tidy-up at the end.
  log.length = 0;
  await engine.demolishRide(4);
  assert.deepEqual(log, ["hold ride demolition", "perform ridedemolish", "settle", "release"]);
});

test("MotorStage drives ride_voucher campaign through new_campaign ride_dropdown", async () => {
  const game = new FakeGame();
  game.rides.push({ id: 7, name: "Launch Coaster", price: [40, 0], status: 1, at: { x: 600, y: 200, z: 0 }, listPage: 0 });
  const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
  await engine.init();
  const stage = makeStageFrom(game, engine);

  const res = await stage.performActions(
    [call("parkmarketing", { type: AdCampaignType.ride_voucher, item: 7, duration: 2 })],
    false,
  );
  assert.equal(res.results[0]?.ok, true);
  assert.deepEqual(game.direct, []);
  assert.equal(game.log.some((a) => a.action === "parkmarketing" && a.args?.type === 1 && a.args?.item === 7), true);
  assert.equal(game.campaigns.some((c) => c.type === 1 && c.weeks === 2), true);
  await stage.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("MotorStage drives peeppickup pair through guest pickup and world click, with direct-PLACE safety net", async () => {
  // 1) Normal window path: open guest, click pickup, click destination world coordinates.
  {
    const game = new FakeGame();
    game.guests.push({ id: 9, name: "Bob", at: { x: 128, y: 128, z: 0 } });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);
    const res = await stage.performActions(
      [
        call("peeppickup", { type: PeepPickupType.PICKUP, id: 9, x: -32768, y: 0, z: 0, playerId: 0 }),
        call("peeppickup", { type: PeepPickupType.PLACE, id: 9, x: 208, y: 176, z: 14, playerId: 0 }),
      ],
      false,
    );
    assert.equal(res.results[0]?.ok, true);
    assert.equal(res.results[1]?.ok, true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.guests[0]?.at.x, 192);
    assert.equal(game.guests[0]?.at.y, 160);
    await stage.settle();
    assert.deepEqual(game.openKinds(), []);
  }

  // 2) Stranding safety net: if world click misses PLACE, UiManagement issues direct PLACE so guest is never left held.
  {
    const game = new FakeGame();
    game.blockWorldPickupPlace = true;
    game.guests.push({ id: 9, name: "Bob", at: { x: 128, y: 128, z: 0 } });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);
    const res = await stage.performActions(
      [
        call("peeppickup", { type: PeepPickupType.PICKUP, id: 9, x: -32768, y: 0, z: 0, playerId: 0 }),
        call("peeppickup", { type: PeepPickupType.PLACE, id: 9, x: 192, y: 160, z: 14, playerId: 0 }),
      ],
      false,
    );
    assert.equal(res.results[0]?.ok, true);
    assert.equal(res.results[1]?.ok, true);
    assert.equal(game.direct.some((a) => a.action === "peeppickup" && a.args?.type === PeepPickupType.PLACE), true);
    assert.deepEqual(game.guests[0]?.at, { x: 192, y: 160, z: 14 });
    await stage.settle();
    assert.deepEqual(game.openKinds(), []);
  }
});

function makeStageFrom(game: FakeGame, engine: MotorEngine): MotorStage {
  const client = {
    executeBatch: game.executeBatch.bind(game),
    setHighlight: async () => ({ ok: true }),
    focusCamera: async () => ({ ok: true }),
    getRides: game.getRides.bind(game),
    getStaff: game.getStaff.bind(game),
    getSnapshot: game.getSnapshot.bind(game),
    getResearch: game.getResearch.bind(game),
    getGuestsSummary: game.getGuestsSummary.bind(game),
  } as unknown as IpcClient;
  return new MotorStage(client, engine, { rng: () => 0.5 });
}

test("MotorStage performAreaSteps drives native clear_scenery, land, water, and scenery windows with clean fallbacks", async () => {
  const game = new FakeGame();
  game.footpaths.push({ x: 224, y: 160 }, { x: 256, y: 160 });
  const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
  await engine.init();
  const stage = makeStageFrom(game, engine);

  const steps: BuildStep[] = [
    {
      kind: "terrain",
      call: call("clearscenery", { x1: 128, y1: 128, x2: 160, y2: 160, itemsToClear: ClearableItemFlag.SMALL_SCENERY }),
      usesRide: false,
    },
    {
      kind: "paint",
      call: call("surfacesetstyle", { x1: 128, y1: 128, x2: 160, y2: 160, surfaceStyle: 1 }),
      usesRide: false,
    },
    {
      kind: "terrain",
      call: call("landraise", { x1: 128, y1: 128, x2: 128, y2: 128, selectionType: 4 }),
      usesRide: false,
    },
    {
      kind: "terrain",
      call: call("landlower", { x1: 128, y1: 128, x2: 128, y2: 128, selectionType: 4 }),
      usesRide: false,
    },
    {
      kind: "water",
      call: call("waterraise", { x1: 128, y1: 128, x2: 160, y2: 160 }),
      usesRide: false,
    },
    {
      kind: "water",
      call: call("waterlower", { x1: 128, y1: 128, x2: 160, y2: 160 }),
      usesRide: false,
    },
    {
      kind: "scenery",
      call: call("smallsceneryplace", { x: 160, y: 128, z: 0, direction: 0, object: 2, quadrant: 0 }),
      usesRide: false,
    },
    {
      kind: "furnish",
      call: call("footpathadditionplace", { x: 224, y: 160, z: 0, object: 4 }),
      usesRide: false,
    },
    {
      kind: "furnish",
      call: call("footpathadditionplace", { x: 256, y: 160, z: 0, object: 4 }),
      usesRide: false,
    },
    {
      kind: "furnish",
      call: call("footpathadditionremove", { x: 224, y: 160, z: 0 }),
      usesRide: false,
    },
  ];

  const out = await stage.performAreaSteps(steps, false);
  assert.equal(out.completedCount, steps.length);
  assert.equal(out.results.every((r) => r.ok), true);

  // All square/single-tile supported landscaping actions ran through windows (logged), never direct.
  for (const act of ["clearscenery", "landraise", "landlower", "waterraise", "waterlower", "smallsceneryplace", "footpathadditionplace"]) {
    assert.equal(game.log.some((a) => a.action === act), true, `expected ${act} to be logged via window`);
    assert.equal(game.direct.some((a) => a.action === act), false, `expected ${act} not to use direct fallback`);
  }
  assert.equal(game.log.some((a) => a.action === "surfacesetstyle"), true, "expected square surfacesetstyle via land window");
  // Benches ran twice cleanly.
  assert.equal(game.log.filter((a) => a.action === "footpathadditionplace").length, 2);
  assert.deepEqual(game.direct, []);
  assert.equal(game.log.filter(a => a.action === "footpathadditionremove").length, 1);
  // Tool windows should be closed after settle().
  await stage.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("WorldSight resolves covering windows, terrain rotation, and see-through visibility for scenery and guest world clicks", async () => {
  // 1) Covering tool window: placing scenery under the docked Scenery window drags the window aside instead of clicking behind it.
  {
    const game = new FakeGame();
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const out = await stage.performAreaSteps(
      [{ kind: "scenery", call: call("smallsceneryplace", { x: 32, y: 32, z: 0, direction: 0, object: 2, quadrant: 0 }), usesRide: false }],
      false,
    );
    assert.equal(out.results[0]?.ok, true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.log.some((a) => a.action === "smallsceneryplace" && a.args?.x === 32 && a.args?.y === 32), true);
    await stage.settle();
  }

  // 2) Terrain blocker (hill in front): rotates the view clockwise and places scenery through the window.
  {
    const game = new FakeGame();
    game.occluders.push({ x: 160, y: 128, type: "terrain", rotations: [0], pickX: 160, pickY: 160 });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const out = await stage.performAreaSteps(
      [{ kind: "scenery", call: call("smallsceneryplace", { x: 160, y: 128, z: 0, direction: 0, object: 2, quadrant: 0 }), usesRide: false }],
      false,
    );
    assert.equal(out.results[0]?.ok, true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.rotation, 1);
    assert.equal(game.clicks.includes("top_toolbar.rotate_clockwise"), true);
    await stage.settle();
  }

  // 3) Occluding scenery/vegetation: toggles View menu -> vegetation see-through, places scenery, and settle() restores see-through.
  {
    const game = new FakeGame();
    game.occluders.push({ x: 160, y: 128, type: "scenery", clearedBy: "vegetation", pickX: 160, pickY: 160 });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const out = await stage.performAreaSteps(
      [{ kind: "scenery", call: call("smallsceneryplace", { x: 160, y: 128, z: 0, direction: 0, object: 2, quadrant: 0 }), usesRide: false }],
      false,
    );
    assert.equal(out.results[0]?.ok, true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.seeThrough.vegetation, true);
    await stage.settle();
    assert.equal(game.seeThrough.vegetation, false);
  }

  // 4) Generic across any world click: guest window covering destination is dragged out of the way before dropping guest.
  {
    const game = new FakeGame();
    game.windowSpawnPos.guest = { x: 140, y: 90 };
    game.guests.push({ id: 9, name: "Bob", at: { x: 128, y: 128, z: 0 } });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const res = await stage.performActions(
      [
        call("peeppickup", { type: PeepPickupType.PICKUP, id: 9, x: -32768, y: 0, z: 0, playerId: 0 }),
        call("peeppickup", { type: PeepPickupType.PLACE, id: 9, x: 192, y: 160, z: 0, playerId: 0 }),
      ],
      false,
    );
    assert.equal(res.results[0]?.ok, true);
    assert.equal(res.results[1]?.ok, true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.guests[0]?.at.x, 192);
    assert.equal(game.guests[0]?.at.y, 160);
    await stage.settle();
  }
});

test("MotorStage performAreaSteps drives native ride_construction track-builder for stations, pieces, specials, demolish, and huts", async () => {
  const game = new FakeGame();
  game.rides.push({ id: 5, name: "Neuro Coaster 1", price: [40, 0], status: 0, at: { x: 320, y: 160, z: 0 }, listPage: 0 });
  const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
  await engine.init();
  const stage = makeStageFrom(game, engine);

  const steps: BuildStep[] = [
    {
      kind: "track",
      tile: { x: 10, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 320, y: 160, z: 0, direction: 2, trackType: TrackElemType.BEGIN_STATION, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 11, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 352, y: 160, z: 0, direction: 2, trackType: TrackElemType.END_STATION, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 12, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 384, y: 160, z: 0, direction: 2, trackType: TrackElemType.UP_25, trackPlaceFlags: TrackPlaceFlag.CHAIN_LIFT, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 13, y: 5 },
      z: 16,
      call: call("trackplace", { ride: 5, rideType: 52, x: 416, y: 160, z: 16, direction: 2, trackType: TrackElemType.FLAT, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 14, y: 5 },
      z: 16,
      call: call("trackplace", { ride: 5, rideType: 52, x: 448, y: 160, z: 16, direction: 2, trackType: TrackElemType.DOWN_25, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 15, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 480, y: 160, z: 0, direction: 2, trackType: TrackElemType.LEFT_VERTICAL_LOOP, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 16, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 512, y: 160, z: 0, direction: 2, trackType: TrackElemType.BRAKES, trackPlaceFlags: 0, brakeSpeed: 12 }),
      usesRide: true,
    },
    {
      kind: "track",
      tile: { x: 17, y: 5 },
      z: 0,
      call: call("trackplace", { ride: 5, rideType: 52, x: 544, y: 160, z: 0, direction: 2, trackType: TrackElemType.RIGHT_QUARTER_TURN_1_TILE, trackPlaceFlags: 0, brakeSpeed: 0 }),
      usesRide: true,
    },
    {
      kind: "demolish",
      undoHead: { rideId: 5, x: 576, y: 160, z: 0, direction: 3 },
      tile: { x: 17, y: 5 },
      z: 0,
      call: call("trackremove", { x: 544, y: 160, z: 0, direction: 2, trackType: TrackElemType.RIGHT_QUARTER_TURN_1_TILE, sequence: 0 }),
      usesRide: false,
    },
    {
      kind: "entrance",
      tile: { x: 11, y: 4 },
      z: 0,
      call: call("rideentranceexitplace", { ride: 5, x: 352, y: 128, direction: 1, station: 0, isExit: false }),
      usesRide: true,
    },
    {
      kind: "exit",
      tile: { x: 11, y: 6 },
      z: 0,
      call: call("rideentranceexitplace", { ride: 5, x: 352, y: 192, direction: 3, station: 0, isExit: true }),
      usesRide: true,
    },
  ];

  const out = await stage.performAreaSteps(steps, true);
  assert.equal(out.completedCount, steps.length);
  assert.equal(out.results.every((r) => r.ok), true);
  assert.deepEqual(game.direct, []);
  assert.equal(game.log.filter((a) => a.action === "trackplace").length, 8);
  assert.equal(game.log.filter((a) => a.action === "trackremove").length, 1);
  assert.equal(game.log.filter((a) => a.action === "rideentranceexitplace").length, 2);
  assert.equal(game.clicks.includes("ride_construction.slope_up"), true);
  assert.equal(game.clicks.includes("ride_construction.chain_lift"), true);
  assert.equal(game.clicks.includes("dropdown.Vertical Loop (Left)"), true);
  assert.equal(game.clicks.includes("ride_construction.speed_up"), true);
  assert.equal(game.clicks.includes("ride_construction.demolish"), true);
  assert.equal(game.clicks.includes("ride_construction.entrance"), true);
  assert.equal(game.clicks.includes("ride_construction.exit"), true);

  // A closed circuit may reopen with a station selected. Never click
  // Demolish on an unverified selection before removing the requested piece.
  const state = engine.uiState.bind(engine);
  engine.uiState = async () => {
    const ui = await state();
    if (ui?.construction) ui.construction.state = "selected";
    return ui;
  };
  const remove = steps.find(step => step.kind === "demolish")!;
  await stage.performAreaSteps([remove], true);
  assert.equal(game.clicks.filter(c => c === "ride_construction.demolish").length, 1);
  assert.deepEqual(game.direct, [remove.call]);
  await stage.settle();
  assert.deepEqual(game.openKinds(), []);
});

test("MotorStage dismissStartupWindows closes OpenRCT2's startup park objective window", async () => {
  const game = new FakeGame();
  const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
  await engine.init();
  const stage = makeStageFrom(game, engine);

  await engine.openWindow({ kind: "park", tab: 5 });
  assert.deepEqual(game.openKinds(), ["park"]);

  await stage.dismissStartupWindows();
  assert.equal(game.clicks.includes("park.close"), true);
  assert.deepEqual(game.openKinds(), []);
  assert.equal(engine.captured, false);

  const clickCount = game.clicks.length;
  await stage.dismissStartupWindows();
  assert.equal(game.clicks.length, clickCount);
});

test("UiCoasterBuilder clicks exact 3-tile/5-tile curves and helices without banking widgets or closing ride_construction", async () => {
  // 1) Coaster with banking: tight 3-tile turns, wide 5-tile turns, and banked helices never reopen or fall back.
  {
    const game = new FakeGame();
    game.rides.push({ id: 6, name: "Tight & Wide", price: [40, 0], status: 0, at: { x: 320, y: 160, z: 0 }, listPage: 0 });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const steps: BuildStep[] = [
      {
        kind: "track",
        tile: { x: 10, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 320, y: 160, z: 0, direction: 2, trackType: TrackElemType.BEGIN_STATION, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 11, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 352, y: 160, z: 0, direction: 2, trackType: TrackElemType.LEFT_QUARTER_TURN_3_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 12, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 384, y: 160, z: 0, direction: 1, trackType: TrackElemType.RIGHT_BANKED_QUARTER_TURN_3_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 12, y: 6 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 384, y: 192, z: 0, direction: 2, trackType: TrackElemType.BANKED_LEFT_QUARTER_TURN_5_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 13, y: 6 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 416, y: 192, z: 0, direction: 1, trackType: TrackElemType.RIGHT_QUARTER_TURN_5_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 13, y: 7 },
        z: 0,
        call: call("trackplace", { ride: 6, rideType: 52, x: 416, y: 224, z: 0, direction: 2, trackType: TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_SMALL, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 14, y: 7 },
        z: -32,
        call: call("trackplace", { ride: 6, rideType: 52, x: 448, y: 224, z: -32, direction: 0, trackType: TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_LARGE, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
    ];

    const out = await stage.performAreaSteps(steps, true);
    assert.equal(out.completedCount, steps.length);
    assert.equal(out.results.every((r) => r.ok), true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.clicks.includes("ride_construction.left_curve_small"), true);
    assert.equal(game.clicks.includes("ride_construction.right_curve_small"), true);
    assert.equal(game.clicks.includes("ride_construction.left_curve"), true);
    assert.equal(game.clicks.includes("ride_construction.right_curve"), true);
    assert.equal(game.clicks.includes("ride_construction.left_curve_large"), false);
    assert.equal(game.clicks.includes("ride_construction.right_curve_large"), false);
    assert.equal(game.clicks.includes("ride_construction.slope_down_steep"), true);
    assert.equal(game.clicks.includes("ride_construction.slope_up_steep"), true);
    assert.equal(game.clicks.includes("ride_construction.special_track_dropdown"), false);
    assert.equal(game.clicks.filter((c) => c === "ride_construction.close").length, 0);

    await stage.settle();
    assert.deepEqual(game.openKinds(), []);
  }

  // 2) Non-banking coaster (bank_* widgets hidden & disabled): builds slopes and 3-tile/5-tile turns without falling back.
  {
    const game = new FakeGame();
    game.hideBanking = true;
    game.rides.push({ id: 7, name: "Junior Coaster", price: [40, 0], status: 0, at: { x: 320, y: 160, z: 0 }, listPage: 0 });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const steps: BuildStep[] = [
      {
        kind: "track",
        tile: { x: 10, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 7, rideType: 52, x: 320, y: 160, z: 0, direction: 2, trackType: TrackElemType.BEGIN_STATION, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 11, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 7, rideType: 52, x: 352, y: 160, z: 0, direction: 2, trackType: TrackElemType.UP_25, trackPlaceFlags: TrackPlaceFlag.CHAIN_LIFT, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 12, y: 5 },
        z: 16,
        call: call("trackplace", { ride: 7, rideType: 52, x: 384, y: 160, z: 16, direction: 2, trackType: TrackElemType.LEFT_QUARTER_TURN_3_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 13, y: 5 },
        z: 16,
        call: call("trackplace", { ride: 7, rideType: 52, x: 416, y: 160, z: 16, direction: 1, trackType: TrackElemType.RIGHT_QUARTER_TURN_5_TILES, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
    ];

    const out = await stage.performAreaSteps(steps, true);
    assert.equal(out.completedCount, steps.length);
    assert.equal(out.results.every((r) => r.ok), true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.clicks.includes("ride_construction.left_curve_small"), true);
    assert.equal(game.clicks.includes("ride_construction.right_curve"), true);
    assert.equal(game.clicks.filter((c) => c === "ride_construction.close").length, 0);

    await stage.settle();
    assert.deepEqual(game.openKinds(), []);
  }

  // 3) Quarter-helix-only coaster (Inverted / Compact Inverted): builds quarter banked helices via curve + bank + steep slope.
  {
    const game = new FakeGame();
    game.quarterHelixOnly = true;
    game.rides.push({ id: 8, name: "Inverted Coaster", price: [40, 0], status: 0, at: { x: 320, y: 160, z: 0 }, listPage: 0 });
    const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
    await engine.init();
    const stage = makeStageFrom(game, engine);

    const steps: BuildStep[] = [
      {
        kind: "track",
        tile: { x: 10, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 8, rideType: 3, x: 320, y: 160, z: 0, direction: 2, trackType: TrackElemType.BEGIN_STATION, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 11, y: 5 },
        z: 0,
        call: call("trackplace", { ride: 8, rideType: 3, x: 352, y: 160, z: 0, direction: 2, trackType: TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
      {
        kind: "track",
        tile: { x: 12, y: 5 },
        z: -16,
        call: call("trackplace", { ride: 8, rideType: 3, x: 384, y: 160, z: -16, direction: 1, trackType: TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP, trackPlaceFlags: 0, brakeSpeed: 0 }),
        usesRide: true,
      },
    ];

    const out = await stage.performAreaSteps(steps, true);
    assert.equal(out.completedCount, steps.length);
    assert.equal(out.results.every((r) => r.ok), true);
    assert.deepEqual(game.direct, []);
    assert.equal(game.clicks.includes("ride_construction.left_curve"), true);
    assert.equal(game.clicks.includes("ride_construction.right_curve"), true);
    assert.equal(game.clicks.includes("ride_construction.slope_down_steep"), true);
    assert.equal(game.clicks.includes("ride_construction.slope_up_steep"), true);
    assert.equal(game.clicks.includes("ride_construction.special_track_dropdown"), false);
    assert.equal(game.clicks.filter((c) => c === "ride_construction.close").length, 0);

    await stage.settle();
    assert.deepEqual(game.openKinds(), []);
  }
});

test("a missed orders widget after hiring never repeats the hire", async () => {
  const { game, management, engine } = await setup();
  const inspect = engine.inspectWindow.bind(engine);
  engine.inspectWindow = async (...args) => {
    const w = await inspect(...args);
    if (args[0] === "staff" && w?.widgets) delete w.widgets.checkbox_4;
    return w;
  };
  const hired = await management.perform([call("staffhire", {autoPosition:true,staffType:0,costumeIndex:0,staffOrders:7})],true);
  assert.equal(game.staff.length,1);
  assert.equal(hired.results[0].data?.peep,game.staff[0].id);
  assert.equal(game.staff[0].orders,7);
  assert.deepEqual(game.direct.map(c=>c.action),["staffsetorders"]);
  await management.settle();
});

test("a lost hire notification is reconciled with the roster before retrying", async () => {
  const { game, engine } = await setup();
  const op = new UiOperator(engine, new Choreographer(engine, () => 0.5));
  const click = op.clickForAction.bind(op);
  op.clickForAction = async (...args) => {
    const entry = await click(...args);
    return args[3] === "staffhire" ? null : entry;
  };
  const management = new UiManagement(op, game);
  const result = await management.perform([
    call("staffhire", {autoPosition: true, staffType: 0, costumeIndex: 0, staffOrders: 7}),
  ], true);
  assert.equal(game.staff.length, 1);
  assert.equal(game.staff[0].orders, 7);
  assert.equal(result.results[0].data?.peep, game.staff[0].id);
  assert.equal(game.direct.length, 0);
  await management.settle();
});

test("a management fallback before the first window releases only its own capture", async () => {
  const { game, engine, management } = await setup();
  // No height hint means the motor cannot safely target the parcel.
  const parcel = call("landbuyrights", { x1: 32, y1: 32, x2: 32, y2: 32, setting: 0 });
  await management.perform([parcel], true);
  assert.deepEqual(game.direct, [parcel]);
  assert.deepEqual(game.openKinds(), []);
  await management.settle();
  assert.equal(game.captured, false);

  await engine.capture(true);
  await management.settle();
  assert.equal(game.captured, true, "an unrelated operation owns the pointer");
  await engine.capture(false);
});

test("a build stops clicking after losing capture and cannot release a later build's pointer", async () => {
  const { game, engine } = await setup();
  const stage = makeStageFrom(game, engine);
  const path = call("footpathplace", { x: 160, y: 160, z: 112 });
  const build = await stage.beginBuild({
    kind: "path", label: "Path", site: { x: 5, y: 5 }, rotation: 0, baseZ: 112,
    footprint: [{ x: 5, y: 5 }], steps: [{ kind: "path", call: path, usesRide: false }], queueTiles: 0, exitTiles: 0,
  });
  assert.ok(build);
  assert.equal(game.captured, true);
  const capture = engine.capture.bind(engine);
  engine.capture = async enabled => enabled ? false : capture(false);
  const ctx = { index: 0, total: 1 };
  assert.equal(await build.step(0, path, ctx), null);
  assert.equal(game.captured, false);
  engine.capture = capture;
  assert.equal(await build.step(0, path, ctx), null);
  assert.deepEqual(game.clicks, []);
  await build.end();

  await engine.capture(true);
  await build.end();
  assert.equal(game.captured, true);
  await engine.capture(false);
});

test("a lost pickup receipt never repeats pickup while the matching staff tool is armed", async () => {
  const { game, engine } = await setup();
  game.staff.push({ id: 12, type: 0, name: "Pat", orders: 1 });
  const op = new UiOperator(engine, new Choreographer(engine, () => 0.5));
  const notes: string[] = [];
  const management = new UiManagement(op, game, (message) => notes.push(message));
  const original = engine.uiState.bind(engine);
  let held = false;
  let pickups = 0;
  engine.uiState = async () => {
    const state = await original();
    if (state && held) state.tool = { window: "staff", windowNumber: 12, key: "pickup", widget: 9 };
    return state;
  };
  op.clickable = async () => true;
  op.clickForAction = async () => {
    pickups++;
    held = true;
    return null;
  };
  let searches = 0;
  op.findInWorld = async () => { searches++; return null; };
  const calls = [
    call("peeppickup", { type: PeepPickupType.PICKUP, id: 12, x: 0, y: 0, z: 0, playerId: 0 }),
    call("peeppickup", { type: PeepPickupType.PLACE, id: 12, x: 64, y: 64, z: 0, playerId: 0 }),
  ];
  await management.perform(calls, true);
  assert.equal(pickups, 1);
  assert.deepEqual(game.direct, [calls[1]]);
  assert.equal(searches, 2);
  assert.ok(notes.some(message => message.includes("Direct placement at (64,64,0): no visible drop target")));
  await management.settle();
});

test("draft launch tuning uses the menu row and raw operation value", async () => {
  const { game, engine } = await setup();
  game.rides.push({ id: 7, name: "Launch", price: [20, 0], status: 0, at: null, listPage: 0 });
  const [ride] = await game.getRides();
  assert.ok(ride);
  ride.maintenance = { inspectionInterval: 2, reliability: 98, empty: true, departFlags: 0, minWait: 10, maxWait: 60 };
  game.getRides = async () => [ride];
  const op = new UiOperator(engine, new Choreographer(engine, () => 0.5));
  const { serviceSetting } = rideFlows({ operator: op, link: game, note: () => {} });
  const signal = new AbortController().signal;
  const mode = RideMode.POWERED_LAUNCH;
  op.inspect = async () => ({
    kind: "ride", number: 7, x: 0, y: 0, width: 200, height: 200, page: 2,
    rideModes: [0, mode], operationOption: 20,
  });
  op.chooseFromDropdown = async (_, id, key, row) => {
    assert.deepEqual([id, key, row], [7, "mode_dropdown", { index: 1 }]);
    return true;
  };
  const settingCall = (setting: number, value: number) => call("ridesetsetting", { ride: 7, setting, value });
  const change = settingCall(RideSetSetting.MODE, mode);
  const launch = settingCall(RideSetSetting.OPERATION, 22);
  op.awaitAction = async () => ({ ...change, seq: 1, ok: true, cost: 0 });
  assert.ok((await serviceSetting(change, signal))?.ok);
  op.clickable = async () => true;
  op.stepSpinner = async (_, id, key, clicks) => {
    assert.deepEqual([id, key, clicks], [7, "mode_tweak_increase", 2]);
    return { ...launch, seq: 2, ok: true, cost: 0 };
  };
  assert.ok((await serviceSetting(launch, signal))?.ok);
  assert.equal(await serviceSetting(settingCall(RideSetSetting.MODE, 255), signal), null);
});

test("rectangular paint uses one exact direct edit without rounding up to a square brush", async () => {
  const {game,engine} = await setup();
  const stage = makeStageFrom(game, engine);
  const steps: BuildStep[] = [
    {
      kind: "paint",
      call: call("surfacesetstyle", { x1: 128, y1: 128, x2: 192, y2: 160, surfaceStyle: 1 }),
      usesRide: false,
    },
  ];
  const result = await stage.performAreaSteps(steps, true);
  await stage.settle();
  assert.equal(result.completedCount, 1);
  assert.deepEqual(game.direct, [steps[0]!.call]);
  assert.equal(game.captured, false);
  assert.deepEqual(game.openKinds(), []);
});

test("a build theme uses the native palette order and skips unavailable colours", async () => {
  const { game, engine } = await setup();
  const op = new UiOperator(engine, new Choreographer(engine, () => 0.5));
  const { buildSetting } = rideFlows({ operator: op, link: game, note: () => {} });
  const signal = new AbortController().signal;
  const state = await engine.uiState();
  assert.ok(state);
  engine.uiState = async () => ({ ...state, colourOrder: [8, 5, 2] });
  op.inspect = async () => ({ kind: "ride", number: 7, x: 0, y: 0, width: 200, height: 200, page: 4 });
  op.widget = async () => ({ onPage: true, isVisible: true });
  const colour = call("ridesetappearance", { ride: 7, type: RideSetAppearanceType.TRACK_COLOUR_MAIN, index: 0, value: 5 });
  let clicks = 0;
  op.chooseFromDropdown = async (_, id, key, row) => {
    clicks++;
    assert.deepEqual([id, key, row], [7, "main_colour", { index: 1 }]);
    return true;
  };
  op.awaitAction = async (_, action, _signal, matches) => {
    const entry = { ...colour, seq: 1, ok: true, cost: 0 };
    assert.equal(action, colour.action);
    assert.ok(matches?.(entry));
    assert.equal(matches?.({ ...entry, args: { ...entry.args, ride: 8 } }), false);
    return entry;
  };
  assert.ok((await buildSetting(colour, signal))?.ok);
  op.widget = async () => ({ onPage: true, isVisible: false });
  for (const type of [
    RideSetAppearanceType.TRACK_COLOUR_MAIN, RideSetAppearanceType.TRACK_COLOUR_ADDITIONAL,
    RideSetAppearanceType.TRACK_COLOUR_SUPPORTS, RideSetAppearanceType.VEHICLE_COLOUR_BODY,
    RideSetAppearanceType.VEHICLE_COLOUR_TRIM, RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY,
  ]) {
    assert.deepEqual(await buildSetting({ ...colour, args: { ...colour.args, type } }, signal),
      { ok: true, cost: 0, error: 0 });
  }
  for (const widget of [null, { onPage: false }, { onPage: true, isVisible: true, isDisabled: true }]) {
    op.widget = async () => widget;
    assert.equal(await buildSetting(colour, signal), null);
  }
  assert.equal(clicks, 1);
});

test("staff pickup keeps its owner window and suppresses the world click if pickup is cancelled during hover", async () => {
  const { game, engine } = await setup();
  game.staff.push({ id: 12, type: 0, name: "Pat", orders: 1 });
  const op = new UiOperator(engine, new Choreographer(engine, () => 0.5));
  const management = new UiManagement(op, game, () => {});
  const original = engine.uiState.bind(engine);
  let held = false;
  let hovered = false;
  let clicked = false;
  engine.uiState = async () => {
    const state = await original();
    if (state && held) state.tool = { window: "staff", windowNumber: 12, key: "pickup", widget: 9 };
    return state;
  };
  op.clickable = async () => true;
  op.clickForAction = async () => {
    held = true;
    return null;
  };
  op.findInWorld = async (_point, accept, _signal, options) => {
    assert.ok(options?.keepOpen?.has("staff"));
    assert.equal(accept({ type: "footpath", overWorld: true, z: 112 }), false);
    assert.equal(accept({ type: "footpath", overWorld: true, z: 176 }), true);
    engine.pick = async () => ({ type: "terrain", overWorld: true });
    engine.moveCursor = async () => { hovered = true; held = false; };
    engine.cursorAction = async () => { clicked = true; };
    return { x: 250, y: 300 };
  };
  await assert.rejects(management.perform([
    call("peeppickup", { type: PeepPickupType.PICKUP, id: 12, x: 0, y: 0, z: 0, playerId: 0 }),
    call("peeppickup", { type: PeepPickupType.PLACE, id: 12, x: 64, y: 64, z: 176, playerId: 0 }),
  ], true), /ended before placement/);
  assert.ok(hovered);
  assert.equal(clicked, false);
  assert.deepEqual(game.direct, []);
  await management.settle();
});
