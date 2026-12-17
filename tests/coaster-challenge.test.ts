import { briefState } from "../packages/orchestrator/src/director/brief.ts";
import { formatParkBrief } from "../packages/orchestrator/src/director/presenter.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { makeStubWorld, makeStubCoasterDraft } from "./helpers/stub-engine.ts";
import { CoasterTestWatch, siteRecovery } from "../packages/orchestrator/src/director/scenario.ts";
import { formatCoasterBuilderState, formatInspectReport } from "../packages/orchestrator/src/director/presenter.ts";
import { presentDraft } from "../packages/orchestrator/src/coaster/guidance.ts";

function park() {
  const w = makeStubWorld();
  w.snapshot.scenario.objectiveType = "10RollercoastersLength";
  w.snapshot.scenario.objectiveLength = 1000;
  w.research.inventedRides = [{ objectIndex: 5, category: "rollercoaster", rideType: 1, name: "Giga", identifier: "test" }];
  Object.assign(w.rides[0]!, { excitement: -1, lengthMetres: 3248, operation: { objectIndex: 5, mode: 1, liftHillSpeed: 5 } });
  return w;
}

test("Preview compares both conditions without exposing projected data in assisted mode", () => {
  const w = park();
  const draft = makeStubCoasterDraft({ options: [{
    choice: 1, label: "Close", kind: "close_circuit", category: "close", preview: "E=3.96",
    projected: { metres: 976, excitement: 396 },
  }] });
  const report = () => formatCoasterBuilderState(draft, "engineering", w);
  assert.match(report(), /24m short, 3.04 below excitement target/);
  const assisted = formatCoasterBuilderState(draft, "assisted", w);
  assert.match(assisted, /0\/10.*7.00.*1000m/);
  assert.doesNotMatch(assisted, /976|3\.96|short/);
  assert.doesNotMatch(JSON.stringify(presentDraft(draft, "assisted")), /projected/);
  draft.isClosed = true;
  draft.sim.reachedEnd = false;
  draft.sim.rideLengthMeters = 721;
  assert.match(report(), /721m traveled, incomplete simulation/);
  draft.sim.completedCircuit = true;
  draft.sim.rideLengthMeters = 1000;
  draft.sim.ratings = { excitement: 700, intensity: 800, nausea: 500 };
  assert.doesNotMatch(report(), /below|short|incomplete/);
  w.snapshot.scenario.objectiveLength = 1200;
  assert.match(report(), /200m short/);
});

test("Long unrated tests use game time and reset after a retest or a rating", () => {
  const w = park(), watch = new CoasterTestWatch(), ride = w.rides[0]!;
  for (let i = 0; i < 50; i++) assert.deepEqual(watch.observe(w), []);
  w.snapshot.date.ticksElapsed += 16384;
  w.overdueTests = watch.observe(w);
  assert.deepEqual(w.overdueTests, [ride.id]);
  assert.match(formatInspectReport("scenario", w), /distance provisional/);
  assert.match(formatInspectReport("operations", w), /unrated.*service_ride/);
  assert.equal(siteRecovery(w), "");
  ride.operation!.numCarsPerTrain = 3;
  assert.deepEqual(watch.observe(w), []);
  w.snapshot.date.ticksElapsed += 16384;
  ride.excitement = 699;
  assert.deepEqual(watch.observe(w), []);
  assert.match(siteRecovery(w), /#1/);
  ride.excitement = 700;
  assert.equal(siteRecovery(w), "");
  ride.excitement = -1;
  assert.deepEqual(watch.observe(w), []);
});

test("saved coaster numbers survive interleaving research, removals and relisting", async () => {
  const { EngineCatalog } = await import("../packages/orchestrator/src/director/live/catalog.ts");
  const { listBuildCatalog } = await import("../packages/orchestrator/src/director/live/proposals.ts");
  const catalog = new EngineCatalog({} as never, "");
  const design = (rideType: number, name: string) => ({
    rideType, name, vehicleObjectId: "", trackElements: [{}], excitement: 610, spaceRequiredX: 8, spaceRequiredY: 6,
  });
  catalog.designs = () => [
    design(2, "New"), design(1, "Cobra"), design(3, "Roadworks"), design(1, "Other"),
  ] as never;
  const w = park();
  const original = w.research.inventedRides[0]!;
  w.research.inventedRides.push({ ...original, category: "gentle", rideType: 3, objectIndex: 8 });
  const list = async () => (await listBuildCatalog({ catalog } as never, "prebuilt_coaster", w))
    .map(o => [o.number, o.td6Name]);
  assert.deepEqual(await list(), [[1, "Cobra"], [2, "Other"]]);
  w.research.inventedRides.unshift({ ...original, rideType: 2, objectIndex: 9 });
  assert.deepEqual(await list(), [[1, "Cobra"], [2, "Other"], [3, "New"]]);
  w.research.inventedRides.splice(1, 1);
  assert.deepEqual(await list(), [[3, "New"]]);
});

test("a new design never replaces a saved one or shares a name with a shipped one", async () => {
  const { EngineCatalog } = await import("../packages/orchestrator/src/director/live/catalog.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-designs-"));
  try {
    const stock = path.join(root, "Tracks"), saved = path.join(root, "track");
    fs.mkdirSync(stock);
    fs.writeFileSync(path.join(stock, "Goliath.1.TD6"), "");
    const catalog = new EngineCatalog({} as never, stock, saved);
    const save = (name: string) => {
      const file = catalog.newDesignPath(name)!;
      fs.writeFileSync(file, "");
      return path.relative(saved, file);
    };
    assert.equal(save("Neuro's  Revenge!"), "Neuro's Revenge.td6");
    assert.equal(save("neuro's revenge"), "neuro's revenge 2.td6");
    assert.equal(save("Goliath"), "Goliath 2.td6");
    assert.equal(save("../.."), "Neuro Coaster.td6");
    assert.deepEqual(catalog.designs(), [], "unreadable files are left out");
    assert.equal(new EngineCatalog({} as never, stock).newDesignPath("Any"), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("support heights and prices include each sequence, including a low valley under a continuation", async () => {
  const { makeOfflineSpec, makeParkGrid } = await import("./helpers/offline-world.ts");
  const { quoteDesign } = await import("../packages/orchestrator/src/solver/design-quote.ts");
  const grid = makeParkGrid();
  const spec = { ...makeOfflineSpec(), maxHeight: 4, construction: { 1: [225, 24, 32] }, supportPrice: 20 };
  const pieces = [{ x: 96, y: 96, z: 144, direction: 0, tiles: [
    { x: 3, y: 3, lowZ: 144, highZ: 176 }, { x: 4, y: 3, lowZ: 144, highZ: 176 },
  ] }];
  assert.equal(quoteDesign(grid, pieces, [{ type: 1 }], spec), 305);
  grid.applyTiles([{ ...grid.get(4, 3)!, surfaceZ: 96 }]);
  assert.equal(quoteDesign(grid, pieces, [{ type: 1 }], spec), null);
});

test("periodic progress deduplicates qualifying entries, tracks changes and respects designated tracks", () => {
  const w = park();
  w.snapshot.date.ticksElapsed = 0;
  const start = briefState(w);
  w.rides[0].excitement = 710;
  w.rides.push({ ...w.rides[0], id: 62 });
  assert.match(formatParkBrief(w,start), /1\/10 qualifying entries.*\nSince last brief, qualifying entries 0 → 1/);
  const before = briefState(w);
  assert.doesNotMatch(formatParkBrief(w,before), /no net gain/);
  w.snapshot.date.ticksElapsed += 4096;
  assert.match(formatParkBrief(w,before), /no net gain/);
  Object.assign(w.snapshot.scenario, { objectiveType: "finish5Rollercoasters", objectiveExcitement: 700 });
  w.rides[0].indestructibleTrack = true;
  assert.match(formatParkBrief(w), /1\/5 qualifying/);
  w.rides[0].status = "closed";
  assert.match(formatInspectReport("scenario",w), /0\/5 designated/);
});

test("custom discovery describes supported sections and keeps the first-page tutorial brief", async () => {
  const { makeOfflineSegments, makeOfflineSpec } = await import("./helpers/offline-world.ts");
  const { designTraits } = await import("../packages/orchestrator/src/director/coaster-discovery.ts");
  const { formatBuildCatalog } = await import("../packages/orchestrator/src/director/presenter.ts");
  const spec = makeOfflineSpec();
  spec.flags.verticalLoop = true;
  const details = designTraits(spec, makeOfflineSegments());
  assert.equal(details.loops, false);
  assert.ok(details.traits.some(t => t.includes("narrow plots")));
  assert.deepEqual(designTraits(spec, new Map()).traits, []);
  const world = park();
  assert.match(formatParkBrief(world), /suggests sections, simulates runs, offers fixes/);
  assert.doesNotMatch(formatParkBrief(world, briefState(world)), /suggests sections/);
  const options = Array.from({ length: 25 }, (_, i) => ({number:i+1,label:"Junior"}));
  assert.match(formatBuildCatalog("custom_coaster", options), /shoreline/);
  assert.doesNotMatch(formatBuildCatalog("custom_coaster", options, 2), /shoreline/);
  assert.doesNotMatch(formatBuildCatalog("prebuilt_coaster", options), /shoreline/);
});

test("saved layout hints wait for repeat misses and reset on success, funds or reload", async () => {
  const { SavedDesignMisses } = await import("../packages/orchestrator/src/director/coaster-discovery.ts");
  const tracker = new SavedDesignMisses();
  const miss = (tick:number) => tracker.observe("Lake",tick,true);
  assert.deepEqual([1,2,3,4,5,6,7].map(miss), [false,true,false,false,false,false,true]);
  assert.equal(tracker.observe("Lake",8,false),false);
  assert.equal(miss(9),false);
  assert.equal(miss(1),false);
  assert.equal(tracker.observe("Castle",2,true),false);
});
