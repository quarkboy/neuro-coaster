import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { RideMode, RideType, TrackElemType as E, TrackPlaceFlag } from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import {
  getSupportedMacroElements,
  isCustomCoasterEligible,
  walkMacroSpecs,
  withTrackVariant,
} from "../packages/orchestrator/src/coaster/catalog.ts";
import { rankMacroCandidates } from "../packages/orchestrator/src/coaster/ranking.ts";
import { CoasterDraftSession } from "../packages/orchestrator/src/coaster/session.ts";
import { planCustomCoasterStationSites } from "../packages/orchestrator/src/coaster/station-sites.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import { trackPlaceCall } from "../packages/orchestrator/src/solver/track-steps.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { startDraft } from "./helpers/coaster-drafts.ts";

async function withEngine(scenarioPath: string, run: (client: IpcClient) => Promise<void>) {
  const config = loadConfig();
  const userDataPath = fs.mkdtempSync(path.join(config.rootDir, "run/compatibility-"));
  const launcher = new OpenRct2Launcher(config);
  const ipcPort = 19882;
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
  try {
    launcher.start({ scenarioPath, headless: true, userDataPath, ipcPort, hostPort: 11882 });
    await client.connect(150);
    await run(client);
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
}

test("native coaster capabilities, compound track, lifts and returning shuttles", async (t) => {
  await withEngine(loadConfig().defaultScenario, async (client) => {
    const segmentsByType = new Map((await client.getTrackSegments()).map((s) => [s.type, s]));
    const objects = (await client.getObjects("ride")).objects;
    const origin = { x: 1440, y: 1600, z: 224, direction: 2 };
    const getGrid = async () => TileGrid.fromMapResult(await client.getMapTiles());
    const pathStyle = await resolveFootpathStyle(client);

    await t.test("vertical drops require vertical track and a separate holding brake", async () => {
      const { spec } = await client.coasterRideSpec({ rideType: 44 });
      assert.ok(spec);
      const macros = getSupportedMacroElements(spec, segmentsByType);
      for (const [id, descent] of [["drop_vertical", 224], ["drop_vertical_hold", 208]] as const) {
        const macro = macros.find((m) => m.id === id)!;
        assert.equal(walkMacroSpecs(origin, macro.pieces, segmentsByType)?.end.z, origin.z - descent);
      }
      const { spec: wooden } = await client.coasterRideSpec({ rideType: 52 });
      assert.ok(wooden);
      assert.ok(!wooden.supportedTrackTypes.includes(E.DOWN_90));
    });

    await t.test("paired twists restore the base rail and preserve chain flags", async () => {
      for (const rideType of [55, 57, 62]) {
        const { spec } = await client.coasterRideSpec({ rideType });
        assert.ok(spec);
        assert.ok(isCustomCoasterEligible(spec));
        const twist = getSupportedMacroElements(spec, segmentsByType).find((m) => m.id === "flyer_twist")!;
        const walk = walkMacroSpecs(origin, twist.pieces, segmentsByType)!;
        assert.equal(walk.end.z, origin.z);
        const inverted = rideType === 57;
        assert.deepEqual(walk.pieces.map((p) => withTrackVariant(spec, p).inverted), [inverted, !inverted]);
        const lift = withTrackVariant(spec, { ...origin, type: E.UP_25, hasChain: true });
        assert.equal(trackPlaceCall(lift, rideType).args.trackPlaceFlags,
          TrackPlaceFlag.CHAIN_LIFT | (inverted ? TrackPlaceFlag.INVERTED : 0));
      }
    });

    await t.test("a Twister train clears the plunge and compound inversions", async () => {
      const rideType = 51;
      const rideObject = objects.find((o) => o.rideTypes?.includes(rideType))!.index;
      const { spec } = await client.coasterRideSpec({ rideType, rideObject });
      assert.ok(spec);
      const macros = getSupportedMacroElements(spec, segmentsByType);
      const state = { headSpeedMph: 50, headHeightRelZ: 0 };
      const choices = (userSections: number) => rankMacroCandidates(macros, { ...state, userSections }).slice(0, 8);
      assert.equal(choices(1).filter((m) => m.category === "turn").length, 2);
      assert.notDeepEqual(choices(1), choices(2));
      const pieces = (id: string) => macros.find((m) => m.id === id)!.pieces;
      assert.ok(!macros.some((m) => m.id === "drop_vertical_hold"));
      for (const id of ["drop_vertical", "barrel_roll", "zero_g_roll", "inline_twist", "immelmann"]) {
        const walk = walkMacroSpecs(origin, [
          ...[E.BEGIN_STATION, E.MIDDLE_STATION, E.MIDDLE_STATION, E.END_STATION].map((type) => ({ type })),
          ...pieces("lift_vertical_approach"),
          ...(id === "drop_vertical" ? [] : pieces("drop_steep_tall")),
          ...pieces(id), { type: E.FLAT },
        ], segmentsByType)!;
        const sim = await client.coasterSimulate({
          rideType, rideObject, pieces: walk.pieces, includeParkTerrain: false, ignoreClearance: false,
        });
        assert.ok(sim.ok && sim.reachedEnd && !sim.crashed && !sim.stalled, id + " " + sim.error);
      }
    });

    // Use loaded objects directly so scenario research order cannot hide a new draft type.
    for (const [rideType, id] of [[86, "impulse_spike_8"], [0, "lift_curved_left"], [54, "lift_steep"]] as const) {
      await t.test("place " + id, async () => {
        const object = objects.find((o) => o.rideTypes?.includes(rideType))!;
        const { spec } = await client.coasterRideSpec({ rideType, rideObject: object.index });
        assert.ok(spec);
        assert.ok(isCustomCoasterEligible(spec));
        const item = { ...object, category: "rollercoaster", rideType, objectIndex: object.index };
        // A site guarantees some departure. Earlier test rides can block
        // the particular lift under test, so check the other sites too.
        const sites = planCustomCoasterStationSites(await getGrid(), item, spec, segmentsByType, { maxSites: 5 });
        let selected: CoasterDraftSession | undefined;
        for (const site of sites) {
          const start = await startDraft({
            client, getGrid, stage: new HeadlessStage(), segmentsByType, pathStyle,
          }, site);
          assert.ok(start.ok, start.ok ? "" : start.error);
          if (start.view.options.some(o => o.macroId === id)) {
            selected = start.session;
            break;
          }
          assert.ok((await start.session.scrap()).ok);
        }
        assert.ok(selected, "No site offered " + id);
        const session = selected;
        const add = async () => {
          const option = session.getView().options.find((o) => o.macroId === id);
          assert.ok(option);
          const result = await session.addElement(option.choice);
          assert.ok(result.ok, result.message);
        };
        await add();
        if (rideType === 86) {
          assert.ok(session.getView().isClosed);
          assert.equal(session.getView().options.length, 0);
          assert.ok((await session.undoElements(1)).ok);
          assert.ok(!session.getView().isClosed);
          await add();
          const fastest = await session.tune({ launchSpeedMph: 74 });
          assert.ok(fastest.ok, fastest.message);
          assert.match(fastest.message, /launch=74mph/);
          const unsafe = await session.finish({ name: "Too fast", openImmediately: true });
          assert.ok(!unsafe.ok, unsafe.message);
          assert.match(unsafe.message, /did not safely return/);
          assert.ok((await session.tune({ launchSpeedMph: 50 })).ok);
          const finish = await session.finish({ name: "Spike", openImmediately: true });
          assert.ok(finish.ok, finish.message);
          const ride = (await client.getRides()).find((r) => r.name === "Spike");
          assert.equal(ride?.operation?.numTrains, 1);
          assert.equal(ride?.operation?.numCarsPerTrain, session.getView().numCarsPerTrain);
        }
      });
    }
  });
});

test("a deliberate holding-brake stop releases before the vertical plunge", async (t) => {
  const scenario = path.join(loadConfig().rct2DataPath, "Scenarios", "Extreme Heights.SC6");
  if (!fs.existsSync(scenario)) return t.skip("Extreme Heights is unavailable");
  await withEngine(scenario, async (client) => {
    const segments = new Map((await client.getTrackSegments()).map((s) => [s.type, s]));
    const rideType = 44;
    const rideObject = (await client.getObjects("ride")).objects.find((o) => o.rideTypes?.includes(rideType))!.index;
    const { spec } = await client.coasterRideSpec({ rideType, rideObject });
    assert.ok(spec);
    const macros = getSupportedMacroElements(spec, segments);
    const walk = walkMacroSpecs({ x: 1440, y: 1600, z: 224, direction: 2 }, [
      ...[E.BEGIN_STATION, E.MIDDLE_STATION, E.MIDDLE_STATION, E.END_STATION].map((type) => ({ type })),
      ...macros.find((m) => m.id === "lift_vertical_approach")!.pieces,
      ...macros.find((m) => m.id === "drop_vertical_hold")!.pieces,
      { type: E.FLAT },
    ], segments)!;
    const sim = await client.coasterSimulate({
      rideType, rideObject, pieces: walk.pieces, includeParkTerrain: false, ignoreClearance: false,
    });
    assert.ok(sim.ok && sim.reachedEnd && !sim.stalled && !sim.crashed, sim.error);
  });
});

test("Extreme Heights builds both launch towers and a Heartline transfer circuit", async t => {
  const scenario = path.join(loadConfig().rct2DataPath, "Scenarios", "Extreme Heights.SC6");
  if (!fs.existsSync(scenario)) return t.skip("Extreme Heights is unavailable");
  await withEngine(scenario, async client => {
    const segmentsByType = new Map((await client.getTrackSegments()).map(s => [s.type, s]));
    const objects = (await client.getObjects("ride")).objects;
    const getGrid = async () => TileGrid.fromMapResult(await client.getMapTiles());
    const pathStyle = await resolveFootpathStyle(client);
    for (const [rideType, mode, name] of [
      [RideType.REVERSE_FREEFALL_COASTER, RideMode.LIM_POWERED_LAUNCH, "Freefall"],
      [RideType.AIR_POWERED_VERTICAL_COASTER, RideMode.POWERED_LAUNCH, "Thrust"],
      [RideType.HEARTLINE_TWISTER_COASTER, RideMode.CONTINUOUS_CIRCUIT, "Twister"],
    ] as const) {
      await t.test(name, async () => {
        const object = objects.find(o => o.rideTypes?.includes(rideType))!;
        const { spec } = await client.coasterRideSpec({ rideType, rideObject: object.index });
        assert.ok(spec && isCustomCoasterEligible(spec));
        const item = { ...object, category: "rollercoaster", rideType, objectIndex: object.index };
        const sites = planCustomCoasterStationSites(await getGrid(), item, spec, segmentsByType, { maxSites: 8 });
        assert.ok(sites.length, "no sites");
        const deps = { client, getGrid, stage: new HeadlessStage(), segmentsByType, pathStyle };
        const start = await startDraft(deps, sites[0]!);
        assert.ok(start.ok, start.ok ? "" : start.error);
        const { session } = start;
        const heartline = rideType === RideType.HEARTLINE_TWISTER_COASTER;
        const options = session.getView().options;
        assert.ok(options.every(o => o.projected));
        if (heartline) assert.ok(options.some(o => o.macroId?.startsWith("heartline_right")));
        const option = options[0]!;
        assert.ok(option);
        const added = await session.addElement(option.choice);
        assert.ok(added.ok, added.message);
        assert.ok(session.getView().isClosed);
        assert.equal(session.getView().isShuttle, !heartline);
        assert.equal(session.getView().options.length, 0);
        const undo = await session.undoElements(1);
        assert.ok(undo.ok, undo.message);
        assert.ok(!session.getView().isClosed);
        const rebuilt = await session.addElement(1);
        assert.ok(rebuilt.ok, rebuilt.message);
        const finish = await session.finish({ name, openImmediately: true });
        assert.ok(finish.ok, finish.message);
        const ride = (await client.getRides()).find(r => r.name === name);
        assert.equal(ride?.status, "open");
        assert.equal(ride.operation?.mode, mode);
        const { pieces } = await client.getRideTracks(ride.id);
        const types = new Set(pieces.map(p => p.type));
        const required = heartline ? [E.HEARTLINE_TRANSFER_UP, E.HEARTLINE_TRANSFER_DOWN, E.LEFT_HEARTLINE_ROLL]
          : [E.REVERSE_FREEFALL_SLOPE, E.REVERSE_FREEFALL_VERTICAL];
        for (const type of required) assert.ok(types.has(type));
      });
    }
  });
});
