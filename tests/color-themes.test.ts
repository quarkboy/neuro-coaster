import assert from "node:assert/strict";
import test from "node:test";
import {
  RctColour,
  RideSetAppearanceType,
} from "@neuro-coaster/protocol";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import {
  withRideOptions,
  type BuildPlan,
} from "../packages/orchestrator/src/solver/build-plan.ts";
import {
  COLOR_THEME_PALETTES,
  buildRideAppearanceCalls,
  resolveColorTheme,
} from "../packages/orchestrator/src/solver/color-themes.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { parseOptions } from "./helpers/menu.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { StubDirectorEngine, makeStubCoasterDraft } from "./helpers/stub-engine.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("color themes resolve valid palettes, build appearance calls, and inject before open in BuildPlan", () => {
  const neon = resolveColorTheme("neon", "any");
  assert.deepEqual(neon, COLOR_THEME_PALETTES.neon);
  assert.equal(neon.trackMain, RctColour.BRIGHT_PURPLE);

  // Random colours belong to the site: the same every time there, different elsewhere.
  const randomPalette = resolveColorTheme("random", "12,34");
  assert.deepEqual(resolveColorTheme("random", "12,34"), randomPalette);
  assert.notDeepEqual(resolveColorTheme("random", "40,7"), randomPalette);
  const retried = withRideOptions(
    { kind: "flat_ride", label: "X", site: { x: 12, y: 34 }, rotation: 0, baseZ: 0, footprint: [], ride: { rideType: 1, rideObject: 1 }, steps: [], queueTiles: 0, exitTiles: 0 },
    { colorTheme: "random" },
  );
  assert.deepEqual(
    retried.steps.map((st) => st.call.args.value),
    buildRideAppearanceCalls(1, "random", "12,34").map((c) => c.args.value),
  );
  for (const val of Object.values(randomPalette)) {
    assert.ok(Number.isInteger(val) && val >= 0 && val <= 31, `Expected valid 0..31 RCT colour, got ${val}`);
  }

  const calls = buildRideAppearanceCalls(9, "goth", "any");
  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.map((c) => [c.args.type, c.args.value]),
    [
      [RideSetAppearanceType.TRACK_COLOUR_MAIN, RctColour.BLACK],
      [RideSetAppearanceType.TRACK_COLOUR_ADDITIONAL, RctColour.BORDEAUX_RED],
      [RideSetAppearanceType.TRACK_COLOUR_SUPPORTS, RctColour.DARK_PURPLE],
      [RideSetAppearanceType.VEHICLE_COLOUR_BODY, RctColour.BLACK],
      [RideSetAppearanceType.VEHICLE_COLOUR_TRIM, RctColour.SATURATED_RED],
      [RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY, RctColour.GREY],
    ],
  );

  const plan: BuildPlan = {
    kind: "flat_ride",
    label: "Merry-Go-Round",
    site: { x: 10, y: 10 },
    rotation: 0,
    baseZ: 112,
    footprint: [{ x: 10, y: 10 }],
    ride: { rideType: 33, rideObject: 0 },
    steps: [
      { kind: "track", tile: { x: 10, y: 10 }, z: 112, call: { action: "trackplace", args: {} }, usesRide: true },
      { kind: "configure", call: { action: "ridesetname", args: { name: "Merry-Go-Round" } }, usesRide: true },
      { kind: "open", call: { action: "ridesetstatus", args: { status: 1 } }, usesRide: true },
    ],
    queueTiles: 1,
    exitTiles: 1,
  };

  const themed = withRideOptions(plan, { name: "Neon Round", colorTheme: "neon" });
  const actions = themed.steps.map((s) => s.call.action);
  assert.deepEqual(actions, [
    "trackplace",
    "ridesetname",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetappearance",
    "ridesetstatus",
  ]);
  assert.equal(themed.steps[1]?.call.args.name, "Neon Round");
  assert.equal(themed.steps[2]?.call.args.value, RctColour.BRIGHT_PURPLE);
});

test("ParkDirector forwards color_theme on choose_site and finish_coaster with one round trip between catalogs", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}`, reconnectDelayMs: 50 });
  const engine = new StubDirectorEngine();
  const director = new ParkDirector(neuro, engine, { settings: new SettingsStore({ autoPauseOnModal: false }) });

  try {
    await director.start();
    await srv.waitForFrame((f) => f.command === "actions/register");
    const regIdx = srv.frames.length;

    // 1. Flat ride commit forwards color_theme
    let idx = srv.frames.length;
    srv.sendAction("p-start-flat", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const flatMenu = director.getActiveMenu()!;

    idx = srv.frames.length;
    srv.sendAction("p-site-flat", "choose_site", {
      menu_id: flatMenu.menuId,
      choice: 1,
      name: "Pastel Carousel",
      color_theme: "pastel",
    });
    const flatRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-site-flat", idx);
    assert.equal(flatRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Pastel Carousel"), idx);
    assert.equal(engine.commits[0]?.colorTheme, "pastel");

    // 2. Reject invalid color_theme by schema validation
    idx = srv.frames.length;
    srv.sendAction("p-start-co", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx);
    const coMenu = director.getActiveMenu()!;

    idx = srv.frames.length;
    srv.sendAction("p-bad-theme", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      color_theme: "ultraviolet",
    });
    const badRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-bad-theme", idx);
    assert.equal(badRes.data?.success, false);

    // 3. Valid custom_coaster choose_site + finish_coaster both forward color_theme
    idx = srv.frames.length;
    srv.sendAction("p-site-co", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      name: "Timber Wolf",
      color_theme: "wood",
    });
    await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
    );
    assert.equal(engine.commits[1]?.colorTheme, "wood");
    engine.coasterDraft = makeStubCoasterDraft({ isClosed: true });

    idx = srv.frames.length;
    srv.sendAction("p-fin-co", "finish_coaster", {
      name: "Nightfall",
      open_immediately: true,
      color_theme: "goth",
    });
    const finRes = await srv.waitForFrame((f) => f.command === "action/result" && f.data?.id === "p-fin-co", idx);
    assert.equal(finRes.data?.success, true);
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("Nightfall"), idx);
    assert.equal(engine.coasterEvents.includes("finish:Nightfall:true:false:goth"), true);

    const churn = srv.frames
      .slice(regIdx)
      .filter((f) => f.command === "actions/register" || f.command === "actions/unregister");
    assert.deepEqual(churn.map(f => f.command), ["actions/unregister", "actions/register", "actions/unregister", "actions/register"]);
    const restored = (churn[3]!.data?.actions as { name: string }[]).map(a => a.name);
    assert.ok(restored.includes("start_build") && restored.includes("choose_site"));
    assert.ok(!restored.includes("inspect_park"));
  } finally {
    director.stop();
    neuro.close();
    await srv.close();
  }
});

test("Live headless OpenRCT2 applies color_theme palettes on flat rides and custom coasters", needsGame(), async () => {
  const game = {
    userDir: "run/test-color-themes-user",
    ipcPort: 19864,
    hostPort: 11905,
    settings: { autoPauseOnModal: false },
  };
  await withLiveDirector(game, async ({ session, srv }) => {
    let idx = srv.frames.length;
    srv.sendAction("p-loan", "manage_finances", { loan_delta_dollars: 25000 });
    await srv.waitForFrame((f) => f.command === "context" && String(f.data?.message).includes("finances"), idx, 15_000);
    await srv.waitForReady(idx);

    // 1. Flat ride built with color_theme: "neon"
    idx = srv.frames.length;
    srv.sendAction("p-flat-propose", "start_build", { category: "gentle_ride", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, 15_000);
    const flatMenu = session.director.getActiveMenu()!;
    assert.ok(flatMenu.proposals.length >= 1);

    idx = srv.frames.length;
    srv.sendAction("p-flat-commit", "choose_site", {
      menu_id: flatMenu.menuId,
      choice: 1,
      name: "Neon Spin",
      color_theme: "neon",
    });
    const flatCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Neon Spin"),
      idx,
      15_000,
    );
    assert.ok(String(flatCtx.data?.message).includes("[neon theme]"), `Got: ${String(flatCtx.data?.message)}`);
    await srv.waitForReady(idx);

    const neonRide = (await session.ipc.getRides()).find((r) => r.name === "Neon Spin");
    assert.ok(neonRide);
    assert.equal(neonRide.status, "open");
    assert.deepEqual(neonRide.colourScheme, {
      main: RctColour.BRIGHT_PURPLE,
      additional: RctColour.BRIGHT_PINK,
      supports: RctColour.BLACK,
    });

    // 2. Custom coaster drafted with "wood", finished with "goth"
    idx = srv.frames.length;
    srv.sendAction("p-co-propose", "start_build", { category: "custom_coaster", item_number: 1 });
    await srv.waitForFrame((f) => f.command === "actions/force", idx, 15_000);
    const coMenu = session.director.getActiveMenu()!;
    assert.ok(coMenu.proposals.length >= 1);

    idx = srv.frames.length;
    srv.sendAction("p-co-site", "choose_site", {
      menu_id: coMenu.menuId,
      choice: 1,
      name: "Cedar Start",
      color_theme: "wood",
    });
    let forceFrame = await srv.waitForFrame(
      (f) => f.command === "actions/force" && ((f.data?.action_names ?? []) as string[]).includes("add_element"),
      idx,
      15_000,
    );
    let draft = session.director.getActiveCoasterDraft()!;
    const coasterId = draft.rideId;

    const stationRide = (await session.ipc.getRides()).find((r) => r.id === coasterId)!;
    assert.deepEqual(stationRide.colourScheme, {
      main: RctColour.SATURATED_BROWN,
      additional: RctColour.LIGHT_BROWN,
      supports: RctColour.DARK_BROWN,
    });

    for (let i = 0; i < 6 && !draft.isClosed; i++) {
      const opts = parseOptions(String(forceFrame.data?.state ?? ""));
      const closeOpt = opts.find((o) => /Close circuit/i.test(o.text));
      const picked =
        draft.sectionCount >= 2 && closeOpt
          ? closeOpt
          : draft.sectionCount === 0
            ? (opts.find((o) => /lift/i.test(o.text)) ?? opts[0]!)
            : draft.sectionCount === 1
              ? (opts.find((o) => /drop/i.test(o.text)) ?? opts[0]!)
              : (opts.find((o) => !/Close circuit|\[WARN:/i.test(o.text)) ?? closeOpt ?? opts[0]!);
      const stepIdx = srv.frames.length;
      srv.sendAction(`p-co-add-${i}`, "add_element", { step_id: draft.stepId, choice: picked.choice });
      forceFrame = await srv.waitForFrame(
        (f) => f.command === "actions/force" && String(f.data?.state).includes(`step_id=${draft.stepId + 1}`),
        stepIdx,
        15_000,
      );
      draft = session.director.getActiveCoasterDraft()!;
    }
    assert.equal(draft.isClosed, true);

    idx = srv.frames.length;
    srv.sendAction("p-co-fin", "finish_coaster", {
      name: "Obsidian Fang",
      open_immediately: true,
      color_theme: "goth",
    });
    const coCtx = await srv.waitForFrame(
      (f) => f.command === "context" && String(f.data?.message).includes("Obsidian Fang"),
      idx,
      15_000,
    );
    assert.ok(String(coCtx.data?.message).includes("[goth theme]"), `Got: ${String(coCtx.data?.message)}`);

    const finishedRide = (await session.ipc.getRides()).find((r) => r.id === coasterId)!;
    assert.equal(finishedRide.status, "open");
    assert.equal(finishedRide.name, "Obsidian Fang");
    assert.deepEqual(finishedRide.colourScheme, {
      main: RctColour.BLACK,
      additional: RctColour.BORDEAUX_RED,
      supports: RctColour.DARK_PURPLE,
    });
  });
});
