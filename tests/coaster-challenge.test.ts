import assert from "node:assert/strict";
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
