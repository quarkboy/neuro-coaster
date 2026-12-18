import assert from "node:assert/strict";
import test from "node:test";
import { guestNeeds, navigationComplaint, LitterObservations } from "../packages/plugin/src/observations.ts";
import { presentDraft, presentCoasterMessage } from "../packages/orchestrator/src/coaster/guidance.ts";
import { draftMessages } from "../packages/orchestrator/src/coaster/messages.ts";
import { makeStubCoasterDraft } from "./helpers/stub-engine.ts";

test("Assisted keeps choices and safety advice without numerical previews or estimated rewards", () => {
  const draft = makeStubCoasterDraft();
  draft.sim.ratings = { excitement: 540, intensity: 610, nausea: 280 };
  draft.sim.crashed = true;
  draft.options[0].label = "★ Water skim (+0.4 est. Excitement) — Lift";
  draft.options[0].warning = "high lat-G (2.5G)";
  draft.diagnostics.push({ kind: "stall", sectionIndex: 1, severity: "fatal",
    message: "Train stalls (entered at 20 mph)" });
  draft.fixes.push({ fixId: 3, kind: "add_station_brakes", sectionIndex: 2,
    summary: "Add graduated brake run before the station (~9 mph entry)" });
  const view = presentDraft(draft, "assisted");
  assert.deepEqual(view.options.map(o => o.choice), [1, 2]);
  assert.equal(view.options[0].preview, "+36ft, 6 pcs");
  assert.equal(view.options[0].warning, "high lat-G");
  assert.equal(view.fixes[0].fixId, 3);
  assert.match(JSON.stringify(view), /Crash risk.*stall/);
  assert.doesNotMatch(JSON.stringify(view), /headSpeed|ratings|mph|2\.5G|E=|est\. Excitement/);
  const finish = draftMessages.finished({ rideId: 6, name: "Skim", opened: true, ratings: draft.sim.ratings });
  assert.match(finish, /E=5\.40/);
  for (const message of [finish, draftMessages.unsafe("3.7G"), draftMessages.added(draft.options[0].label, false),
    draftMessages.fixApplied(draft.fixes[0].summary)]) {
    assert.doesNotMatch(presentCoasterMessage(message, "assisted"), /E=|3\.7G|est\. Excitement|mph/);
  }
  assert.equal(presentDraft(draft, "engineering").options[1].preview, "E=5.40 I=6.10 N=2.80");

  // A located crash names its section, still without speeds.
  draft.diagnostics.unshift({ kind: "crash", sectionIndex: 2, severity: "fatal",
    message: "Train crashes in section #3 (Small drop) at 44 mph." });
  const located = presentDraft(draft, "assisted").diagnostics;
  assert.deepEqual(located.filter(d => d.kind === "crash").map(d => d.message), ["Crash risk (section #3)"]);
});

test("litter memory starts on observation and resets on reuse, absence and rewind", () => {
  const observer = new LitterObservations();
  const item = { id: 7, creationTick: 1 };
  const read = (tick: number) => observer.observe([item], tick)[0];
  assert.deepEqual(read(50000), { observationId: 1, observedTicks: 0 });
  assert.deepEqual(read(55000), { observationId: 1, observedTicks: 5000 });
  item.creationTick++;
  assert.deepEqual(read(56000), { observationId: 2, observedTicks: 0 });
  observer.observe([], 56001);
  assert.deepEqual(read(56002), { observationId: 3, observedTicks: 0 });
  assert.deepEqual(read(100), { observationId: 4, observedTicks: 0 });
});

test("navigation complaints and need bands follow thoughts and visible bar rounding", () => {
  assert.equal(["lost", "cant_find", "cant_find_exit"].every(type => navigationComplaint({ type })), true);
  assert.equal(navigationComplaint({ type: "go_home" }), false);
  assert.deepEqual(guestNeeds({ hunger: 80, thirst: 81, energy: 57, toilet: 171, nausea: 154 }),
    { hungry: true, thirsty: false, tired: false, toilet: true, nauseous: false });
});
