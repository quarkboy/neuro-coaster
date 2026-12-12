import { designHelp, designRide } from "../packages/orchestrator/src/solver/ride-design.ts";
import { layoutTd6 } from "../packages/orchestrator/src/solver/td6-placement.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { RideType, TrackElemType as E, dirDelta } from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { LiveDirectorEngine } from "../packages/orchestrator/src/director/live-engine.ts";
import { payloadOf } from "../packages/orchestrator/src/director/live/proposals.ts";
import { boatCanReturn, customRideLayouts, dockHeight } from "../packages/orchestrator/src/solver/custom-rides.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { makeGrid } from "./helpers/offline-world.ts";
import { WorldModel } from "../packages/orchestrator/src/world/world-model.ts";

test("custom course menus only cover the supported ride types and count playable holes", () => {
  assert.deepEqual(customRideLayouts(RideType.FERRIS_WHEEL), []);
  const holes = new Set<number>([E.MINI_GOLF_HOLE_A, E.MINI_GOLF_HOLE_B, E.MINI_GOLF_HOLE_C]);
  assert.deepEqual(customRideLayouts(RideType.MINI_GOLF).map((d) =>
    d.trackElements.filter((piece) => holes.has(piece.type)).length), [3, 6]);
});

test("a boat dock needs open water at both ends and a navigable way back", () => {
  const grid = makeGrid(7, 5, 80);
  const site = { x: 2, y: 2 };
  for (let x = 1; x <= 5; x++) grid.get(x, 2)!.waterHeight = 96;
  assert.equal(dockHeight(grid, site, 2, 3), 96);
  assert.equal(boatCanReturn(grid, site, 2, 3, 96, []), false);
  for (let x = 1; x <= 5; x++) grid.get(x, 1)!.waterHeight = 96;
  assert.equal(boatCanReturn(grid, site, 2, 3, 96, []), true);
  assert.equal(boatCanReturn(grid, site, 2, 3, 96, [{ x: 3, y: 1 }]), false);
  grid.get(5, 2)!.waterHeight = 0;
  assert.equal(dockHeight(grid, site, 2, 3), null);
});

for (const [scenario, rideTypes] of [
  ["Ghost Town", [RideType.GO_KARTS, RideType.MINI_GOLF]],
  ["Alpine Adventures", [RideType.BOAT_HIRE]],
  ["Crazy Castle", [RideType.BOAT_HIRE]],
] as const) {
  test(`custom_ride builds and opens generated layouts in ${scenario}`, async (t) => {
    const config = loadConfig();
    const scenarioPath = path.join(config.rct2DataPath, "Scenarios", scenario + ".SC6");
    if (!fs.existsSync(scenarioPath)) return t.skip("Scenario unavailable");
    const launcher = new OpenRct2Launcher(config);
    const userDataPath = fs.mkdtempSync(path.join(config.rootDir, "run/custom-rides-"));
    const ipcPort = 19884;
    const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });
    const world = new WorldModel(client);
    try {
      launcher.start({ headless: true, scenarioPath, userDataPath, ipcPort, hostPort: 11884 });
      await client.connect();
      world.attach();
      const engine = new LiveDirectorEngine({
        client, world, stage: new HeadlessStage(), tracksDir: path.join(config.rct2DataPath, "Tracks"),
      });
      const category = "custom_ride";
      for (const rideType of rideTypes) {
        for (const layout of customRideLayouts(rideType)) {
          const view = await engine.refreshWorld();
          const catalog = await engine.listBuildCatalog(category, view);
          const option = catalog.find((o) => o.layoutName === layout.name);
          assert.ok(option, layout.name);
          assert.equal(option.rideItem?.rideType, rideType);
          const result = await engine.proposeSites(category, option, view);
          const proposal = result.proposals[0];
          assert.ok(proposal, layout.name);
          const payload = payloadOf(proposal);
          assert.ok(payload.kind === "build_plan");
          const { plan } = payload;
          assert.equal(plan.kind, category);
          assert.equal(plan.design, undefined);
          assert.ok(plan.queueTiles > 0);
          assert.ok(proposal.summary.includes("queue " + plan.queueTiles + " tiles"));
          const grid = await world.getGrid();
          assert.ok(payload.replan(grid));
          if (rideType === RideType.BOAT_HIRE) {
            const { dx, dy } = dirDelta(plan.rotation);
            for (let i = -1; i <= layout.trackElements.length; i++) {
              assert.equal(grid.get(plan.site.x + dx * i, plan.site.y + dy * i)?.waterHeight, plan.baseZ);
            }
          }
          const built = await engine.commitSite({ ...result, menuId: 1, category }, proposal, {});
          await engine.endPlacement();
          assert.ok(built.ok, layout.name + " " + built.message);
          const live = (await client.getRides()).find((r) => r.id === built.rideId);
          assert.equal(live?.status, "open");
          assert.equal(live?.type, rideType);
          assert.ok(live.stations[0]?.hasEntrance && live.stations[0].hasExit);
          const after = await world.getGrid();
          assert.equal(payload.replan(after), null);
          const reached = new Set(after.getReachablePathTiles().map((p) => p.x + "," + p.y));
          for (const step of plan.steps) {
            if (step.kind !== "path") continue;
            assert.ok(reached.has(step.tile!.x + "," + step.tile!.y), "Disconnected exit path " + JSON.stringify(step.tile));
          }
          assert.ok(proposal.summary.includes((plan.exitTiles + plan.queueTiles) + " new path tiles"));
        }
      }
    } finally {
      world.dispose();
      client.close();
      await launcher.stop();
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });
}

test("the 23 tracked non-coasters have presets and ride-specific palettes", () => {
  const supported = Object.values(RideType).filter(type => customRideLayouts(type).length > 0);
  assert.deepEqual(supported.sort((a,b) => a-b), [
    5,6,8,11,12,14,16,18,20,22,23,24,43,50,60,61,63,67,69,72,78,79,93,
  ]);
  assert.match(designHelp(RideType.DINGHY_SLIDE, [0, 12, 15]), /tube-down/);
  assert.doesNotMatch(designHelp(RideType.LOG_FLUME, [0, 12, 15]), /tube-/);
  assert.match(designHelp(RideType.MINI_GOLF, [201,202,203,204,205]), /holea holeb holec holed holee/);
  assert.throws(() => designRide(RideType.CAR_RIDE, "waterfall", [0,173], new Map()), /Unknown piece/);
  assert.throws(() => designRide(RideType.ROTO_DROP, "0", [], new Map()), /sections/);
  const lift = designRide(RideType.LIFT, "3", [], new Map());
  assert.deepEqual(lift.trackElements.map(p => p.type), [66,67,67,67,66]);
  assert.deepEqual(lift.entranceElements.map(h => h.zUnits), [0,0,24,24]);
  const maze = designRide(RideType.MAZE, "EE-W@WE", [], new Map());
  assert.deepEqual(maze.trackElements.map(p => p.mode), [0,0,0,2,1,0]);
  assert.throws(() => designRide(RideType.MAZE, "@E", [], new Map()), /existing maze cell/);
});

test("authored designs build through the live menu, including a second station and a covered drop", async (t) => {
  const config = loadConfig();
  const scenarioPath = path.join(config.rct2DataPath, "Scenarios", "Build your own Six Flags Park.SC6");
  if (!fs.existsSync(scenarioPath)) return t.skip("Scenario unavailable");
  const launcher = new OpenRct2Launcher(config);
  const userDataPath = fs.mkdtempSync(path.join(config.rootDir, "run/custom-designs-"));
  const ipcPort = 19884;
  const client = new IpcClient({host:"127.0.0.1",port:ipcPort,requestTimeoutMs:15000});
  const world = new WorldModel(client);
  try {
    launcher.start({headless:true, scenarioPath, userDataPath, ipcPort, hostPort:11884});
    await client.connect();
    world.attach();
    const engine = new LiveDirectorEngine({
      client, world, stage:new HeadlessStage(), tracksDir:path.join(config.rct2DataPath,"Tracks"),
    });
    const category = "custom_ride";
    const segments = new Map((await client.getTrackSegments()).map(s => [s.type,s]));
    const rail = designRide(RideType.MINIATURE_RAILWAY, "todiagr diag fromdiagl right auto", [0,42,43], segments);
    assert.ok(layoutTd6(rail,0,segments));
    assert.throws(() => designRide(RideType.GO_KARTS,
      "tightR tightR tightR tightR flat auto", [0,50,51], segments), /overlap/);
    for (const type of Object.values(RideType)) {
      for (const design of customRideLayouts(type)) {
        assert.ok(layoutTd6(design,0,segments), design.name);
      }
    }
    for (const [type, design] of [
      [RideType.LIFT, "1"],
      [RideType.MAZE, "EEESSWWWSSEEE"],
      [RideType.DINGHY_SLIDE, "up crest tube-down tube-valley right auto"],
      [RideType.GO_KARTS, "up crest down valley right auto"],
      [RideType.CHAIRLIFT, "flat flat flat flat flat"],
    ] as const) {
      const view = await engine.refreshWorld();
      const option = (await engine.listBuildCatalog(category,view)).find(o => o.rideItem?.rideType === type);
      assert.ok(option);
      const help = await engine.proposeSites(category,{...option,design:"?"},view);
      assert.ok(help.feedback);
      assert.equal(help.proposals.length,0);
      const result = await engine.proposeSites(category,{...option,design},view);
      const proposal = result.proposals[0];
      assert.ok(proposal,result.feedback ?? option.label);
      const payload = payloadOf(proposal);
      assert.ok(payload.kind === "build_plan");
      const steps = payload.plan.steps;
      if (type === RideType.DINGHY_SLIDE) assert.ok(steps.some(s => s.call.args.trackType === 77));
      if (type === RideType.MAZE) assert.equal(steps.filter(s => s.call.action === "mazesettrack").length,14);
      const built = await engine.commitSite({...result, menuId:1, category},proposal,{});
      await engine.endPlacement();
      assert.ok(built.ok,built.message);
      const ride = (await client.getRides()).find(r => r.id === built.rideId);
      assert.equal(ride?.status,"open");
      assert.equal(ride.stations.filter(s => s.hasEntrance && s.hasExit).length,
        type === RideType.LIFT || type === RideType.CHAIRLIFT ? 2 : 1);
    }
  } finally {
    world.dispose();
    client.close();
    await launcher.stop();
    fs.rmSync(userDataPath,{recursive:true,force:true});
  }
});
