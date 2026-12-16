import { briefState } from "../packages/orchestrator/src/director/brief.ts";
import { rebalanceSummary } from "../packages/orchestrator/src/director/sanitation.ts";
import { RideType } from "@neuro-coaster/protocol";
import assert from "node:assert/strict";
import test from "node:test";
import { formatInspectReport, formatParkBrief, ratingAdvice } from "../packages/orchestrator/src/director/presenter.ts";
import { analyzePark } from "../packages/orchestrator/src/world/analyzer.ts";
import { makeParkGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";

test("patrol gaps and observed backlog are independent, including when all paths have patrols", () => {
  const w = makeStubWorld();
  w.cleaning = { covered: 249, total: 249, overlap: 0, pressure: [{ id: 41, missing: 0, weight: 488 }] };
  w.sanitation = { persistent: 0, unassigned: 0, workers: new Map(), hotspots: [] };
  const staff = () => formatInspectReport("staff", w);
  assert.doesNotMatch(staff(), /Litter:/);
  w.guests.litter = [];
  assert.match(staff(), /Litter: 0/);
  assert.match(staff(), /249\/249/);
  assert.doesNotMatch(staff(), /shared|uncovered|workload|persistent|Zone #/i);
  w.cleaning.covered -= 2;
  w.cleaning.pressure.push({ id: 26, missing: 2, weight: 20 });
  assert.match(staff(), /Zone #26: 2 uncovered/);
  assert.doesNotMatch(staff(), /Zone #41/);
  for (const [total, persistent] of [[1, 0], [29, 13], [76, 61]]) {
    w.guests.litter = Array.from({ length: total }, () => ({ x: 61, y: 80 }));
    w.sanitation.persistent = persistent;
    w.sanitation.hotspots = [{ id: 41, count: total, example: w.guests.litter[0] }];
    assert.match(staff(), /Zone #41.*61,80/);
    if (persistent) assert.ok(staff().includes(persistent + " observed for at least a week"));
    for (const report of [staff(), ratingAdvice(w), formatInspectReport("guests", w), formatParkBrief(w, w.snapshot)]) {
      assert.ok(report.includes("Litter: " + total));
      assert.doesNotMatch(report, /manage_staff|clean_litter|hire_cleanup|0 persistent/);
    }
  }
});

test("keep actionable zero activity for stalled workers and hide empty optional fields", () => {
  const w = makeStubWorld();
  w.staff = [{ id: 7, name: "Pat", staffType: "handyman", orders: 1, x: 32, y: 32, z: 0, patrol: [{ x: 1, y: 1 }] }];
  w.sanitation = { persistent: 3, unassigned: 1, hotspots: [],
    workers: new Map([[7, { persistent: 2, sweeps: 0, bins: 0, elapsed: 4096 }]]) };
  const staff = formatInspectReport("staff", w);
  assert.match(staff, /1 persistent item outside/);
  assert.match(staff, /2 persistent in patrol, recent sweeps 0/);
  assert.doesNotMatch(staff, /bins|watered/);
  Object.assign(w.analysis.zones[0], { drainableTiles: 0, rideIds: [], buildableTiles: 0 });
  const zones = formatInspectReport("zones", w);
  assert.match(zones, /buildable=0/);
  assert.doesNotMatch(zones, /drainable=|rides=\[\]/);
});

test("avoid generic remedies and preserve startup discovery", () => {
  const w = makeStubWorld();
  assert.match(formatParkBrief(w), /Controls:.*start_build/);
  assert.doesNotMatch(formatParkBrief(w, w.snapshot), /Controls:|Park ops:/);
  w.operations = ["#1 closed"];
  assert.doesNotMatch(formatInspectReport("operations", w), /repair|reopen|Page/);
  assert.doesNotMatch(formatInspectReport("scenery", w), /Try another/);
  w.rides[0].price = [];
  w.rides[0].excitement = 0;
  assert.doesNotMatch(formatInspectReport("rides", w), /price=/);
  assert.match(formatInspectReport("rides", w), /E=0.00/);
});

test("alerts report guest needs without prescribing purchases or construction", () => {
  const w = makeStubWorld();
  Object.assign(w.guests, { totalInPark: 100, hungryCount: 60, thirstyCount: 80, tiredCount: 40, nauseousCount: 60, lostCount: 30 });
  const alerts = analyzePark(w.snapshot, [], w.guests, makeParkGrid(32, 32)).bottlenecks.map(b => b.message).join(" ");
  assert.match(alerts, /60\/100 guests are hungry/);
  assert.match(alerts, /80\/100 guests are thirsty/);
  assert.doesNotMatch(alerts, /stall|bench|first aid|kiosk|calmer rides/i);
});

test("later report pages carry usable records without repeating park summaries", () => {
  const w = makeStubWorld();
  w.staff = Array.from({ length: 16 }, (_, id) => ({ id, name: "Worker " + id, staffType: "handyman",
    x: 32, y: 32, z: 0, orders: 1 }));
  w.cleaning = { covered: 7, total: 10, pressure: [], overlap: 1 };
  w.availableSceneryStyles = ["auto","trees"];
  w.analysis.zones = Array.from({ length: 9 }, (_, id) => ({ ...w.analysis.zones[0], id }));
  assert.match(formatInspectReport("staff", w), /7\/10/);
  const staff = formatInspectReport("staff", w, 2);
  assert.doesNotMatch(staff, /7\/10/);
  assert.match(staff, /Worker 15.*roaming/);
  assert.match(formatInspectReport("zones", w), /trees/);
  assert.doesNotMatch(formatInspectReport("zones", w, 2), /trees/);
  assert.match(formatInspectReport("zones", w, 2), /#8 Central Park/);
});

test("rebalance compares actual masks, preserves roaming and only offers help for sustained pressure", () => {
  const w = makeStubWorld();
  const pat = { id: 17, name: "Pat", staffType: "handyman" as const, orders: 1, x: 32, y: 32, z: 0, patrol: [{ x: 1, y: 1 }] };
  w.staff = [pat, { ...pat, id: 524, patrolMode: "roam", patrol: [] }];
  assert.match(rebalanceSummary(w.staff,w.staff), /No routes changed.*1 automatic worker, 1 roaming excluded/);
  assert.match(rebalanceSummary(w.staff,[{ ...pat, patrol: [{ x: 2, y: 1 }] }]), /#17 rerouted/);
  w.sanitation = { persistent: 16, previousPersistent: 13, unassigned: 0, hotspots: [], workers: new Map() };
  const staff = () => formatInspectReport("staff",w);
  assert.match(staff(), /13 → 16[\s\S]*auto_patrol staff_id=524/);
  w.sanitation.persistent = 11;
  assert.doesNotMatch(staff(), /auto_patrol/);
});

test("brief ranks recurring needs and missing services without burying critical alerts", () => {
  const w = makeStubWorld();
  w.rides = [];
  w.guests.litter = [{ x: 1, y: 1, vomit: true }, { x: 2, y: 2 }];
  w.guests.topThoughts = [{ type: "sick", count: 7, item: 65535 }];
  w.analysis.bottlenecks = [{ kind: "hungry_guests", severity: "warning", message: "15 hungry." }];
  const before = briefState(w);
  w.analysis.bottlenecks.unshift({ kind: "closed_ride", severity: "info", message: "Closed ride." },
    { kind: "closed_park", severity: "critical", message: "Park closed." });
  const brief = () => formatParkBrief(w,before);
  assert.match(brief(), /1 vomit, 1 rubbish/);
  assert.match(brief(), /Alerts: Park closed.*Still: 15 hungry.*No open food stalls.*No open first aid rooms/);
  assert.doesNotMatch(brief(), /Closed ride/);
  w.rides = [{ ...makeStubWorld().rides[0], type: RideType.FOOD_STALL, status: "open" }];
  assert.doesNotMatch(brief(), /No open food/);
});

test("only the no-money controls brief mentions wage-free crew hiring", () => {
  const w = makeStubWorld();
  w.snapshot.attendance = { admissions: 0, weeks: [], marketingSpend: 0, noMoney: true, marketingForbidden: true };
  assert.match(formatParkBrief(w), /no wages, hire_handyman count 1–8 per call without zone_id/);
  assert.doesNotMatch(formatParkBrief(w, w.snapshot), /no wages|hire_handyman/);
  w.snapshot.attendance.noMoney = false;
  assert.doesNotMatch(formatParkBrief(w), /no wages/);
});
