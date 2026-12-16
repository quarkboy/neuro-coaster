import test from "node:test";
import assert from "node:assert/strict";
import { AttendanceHistory } from "../packages/plugin/src/attendance-history.ts";
import { GuestFeedback } from "../packages/plugin/src/observations.ts";
import { formatInspectReport, formatParkBrief } from "../packages/orchestrator/src/director/presenter.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import type { AttendanceWeek, CampaignRow } from "@neuro-coaster/protocol";

const ad = { type: 4, weeksLeft: 2, weeklyCost: 3500 };
const week = (campaigns: CampaignRow[] = [], net = 1): AttendanceWeek => ({
  entries: 20, guests: 500, rating: 800, net, campaigns, changes: [], popular: [],
});
function sampleWorld(weeks: AttendanceWeek[] = []) {
  const world = makeStubWorld();
  world.snapshot.attendance = { admissions: 2000, weeks, campaigns: [ad], marketingSpend: 7000,
    noMoney: false, marketingForbidden: false };
  return world;
}

test("weekly observations ignore polling, detect campaign changes and reset on discontinuities", () => {
  const history = new AttendanceHistory();
  const record = (tick: number, admissions: number, guests: number, campaigns: CampaignRow[] = []) =>
    history.observe({ tick, admissions, guests, campaigns, rating: 750, weather: "sunny", rides: 1, open: true, fee: 0 },
      () => [{ id: 4, name: "Spinner", type: 3, totalCustomers: 500 + Math.floor(tick/256), price: 10 }]);
  record(100, 1200, 500);
  record(200, 1203, 501, [ad]);
  record(4195, 1220, 498);
  assert.equal(history.weeks.length, 0);
  record(4196, 1220, 498);
  record(4196, 1220, 498);
  assert.equal(history.weeks.length, 1);
  const w = history.weeks[0];
  assert.deepEqual(w.changes, ["ads"]);
  assert.equal(w.popular[0].visits, 16);
  assert.match(formatInspectReport("attendance", sampleWorld(history.weeks)), /20 entries, ~22 exits, net -2/);
  for (let i = 1; i < 12; i++) record(4196 + 4096*i, 1220+i, 498+i);
  assert.equal(history.weeks.length, 8);
  record(100, 1300, 490);
  assert.equal(history.weeks.length, 0);
  record(4196, 1310, 490);
  record(4200, 5, 10);
  assert.equal(history.weeks.length, 0);
  record(10000, 10, 10);
  assert.equal(history.weeks.length, 0);
});

test("campaign comparison excludes partial and closed weeks, distinguishes unavailable from inactive", () => {
  const world = sampleWorld([week(), { ...week([ad]), entries: 45 },
    { ...week([ad]), entries: 100, changes: ["ads"] }, { ...week(), entries: 0, changes: ["park closed"] }]);
  const report = () => formatInspectReport("attendance", world);
  assert.match(report(), /\$700.*park ads.*2 wk left.*\$350/);
  assert.match(report(), /with ads 45.0 .*without 20.0/);
  assert.doesNotMatch(report(), /Possible attendance plateau/);
  world.snapshot.attendance!.campaigns = undefined;
  assert.match(report(), /unavailable/);
  world.snapshot.attendance!.campaigns = [];
  assert.match(report(), /Active: none/);
});

test("a plateau needs several comparable observations, sustained declines appear in the brief", () => {
  const world = sampleWorld([week(), week()]);
  assert.doesNotMatch(formatParkBrief(world), /plateau/);
  world.snapshot.attendance!.weeks.push(week());
  assert.match(formatParkBrief(world), /Possible plateau/);
  world.snapshot.attendance!.weeks.push(week([], -30), week([], -35));
  assert.match(formatParkBrief(world), /Two weekly declines/);
  assert.doesNotMatch(formatInspectReport("attendance", world), /plateau/);
  assert.match(formatInspectReport("attendance", sampleWorld([week([], 21)])), /exits unknown/);
});

test("retention separates value, affordability and item IDs and counts each guest once per issue", () => {
  const feedback = new GuestFeedback();
  feedback.add(255, 0, ["bad_value","bad_value","cant_afford_item","drink_much","go_home"]
    .map(type => ({ type, item: 1 })), {hungry:false,thirsty:false});
  feedback.add(0, 49, [{ type: "queuing_ages", item: 1 }, { type: "good_value", item: 1 }], {hungry:true,thirsty:false});
  const f = feedback.result();
  assert.equal(f.priceObjections, 1);
  assert.equal(f.cannotAfford, 1);
  assert.deepEqual(f.rideFeedback, [{ id: 1, expensive: 1, unaffordable: 0, waits: 1, goodValue: 1 }]);
  const world = sampleWorld();
  world.guests.totalInPark = 2;
  world.guests.retention = f;
  const report = () => formatInspectReport("retention", world);
  assert.match(report(), /drink 1/);
  assert.doesNotMatch(report(), /can.t afford 0|Navigation complaints by thought|long waits 0/);
  assert.match(report(), /Merry-Go-Round 1 \$1.50.*expensive 1/);
  assert.match(report(), /Cash: none 1, under \$5 but positive 1/);
  world.snapshot.attendance!.noMoney = true;
  assert.doesNotMatch(report(), /Cash:|\$|expensive|Price objections/);
});

test("the October recovery pattern calls for investigation before expansion", () => {
  const world = sampleWorld([{ ...week([ad], 9), rating: 736, guests: 1700 },
    { ...week([ad], 0), rating: 696, guests: 1700, changes: ["ads"] },
    { ...week([], -4), rating: 680, guests: 1696 }]);
  world.snapshot.attendance!.previousMarketingSpend = 7000;
  const report = formatInspectReport("attendance", world);
  assert.match(report, /Previous month \$700/);
  assert.match(report, /Rating down 56.*retention/);
  assert.doesNotMatch(report + formatParkBrief(world), /plateau/);
});

test("navigation thoughts overlap and count each destination once per guest", () => {
  const feedback = new GuestFeedback();
  feedback.add(10, 120, [
    {type:"lost", item:255}, {type:"cant_find_exit",item:255}, {type:"cant_find_exit",item:255},
    {type:"cant_find",item:1}, {type:"cant_find",item:1}, {type:"go_home",item:255}
  ], {hungry:true,thirsty:false});
  feedback.add(255, 120, [{type:"cant_find",item:1}], {hungry:false,thirsty:true});
  feedback.add(10, 120, [{type:"go_home",item:255}], {hungry:true,thirsty:true});
  const world = sampleWorld();
  world.guests.totalInPark = 3;
  world.guests.lostCount = 2;
  world.guests.retention = feedback.result();
  assert.deepEqual(world.guests.retention.navigation, {
    lost:1, exit:1, destination:2, targets:[{id:1,count:2}], unhappy:1, hungry:1,
    thirsty:1, wantHome:1, unhappyHungry:2, unhappyHome:2,
  });
  const report = formatInspectReport("retention",world);
  assert.match(report,/cannot find exit 1, cannot find destination 2/);
  assert.match(report,/Merry-Go-Round 1 \(2\)/);
});

test("a quiet week doesn't invite intervention and no-money parks omit financial advice", () => {
  const w = sampleWorld([week()]);
  assert.doesNotMatch(formatParkBrief(w), /Inspect attendance or retention/);
  assert.doesNotMatch(formatInspectReport("attendance", w), /to compare|Inspect retention/);
  w.snapshot.attendance!.noMoney = true;
  w.snapshot.attendance!.weeks.push(week([], -10));
  assert.doesNotMatch(formatInspectReport("attendance", w), /marketing|ads|advertising|\$/i);
  assert.doesNotMatch(formatInspectReport("rides", w), /profit=|price=/);
});

test("campaign runs use newest-first ranges without merging transitions or unknown weeks", () => {
  const w = sampleWorld([week(), week([ad]), week([ad]), { ...week(), changes: ["ads"] }, week(), week()]);
  const report = formatInspectReport("attendance", w);
  assert.match(report, /1–2 no ads, 3 ad transition, 4–5 park ads, 6 no ads/);
});

test("later ride feedback pages retain counts and omit survey boilerplate", () => {
  const w = sampleWorld();
  w.rides = Array.from({ length: 6 }, (_, id) => ({ ...w.rides[0], id }));
  const feedback = new GuestFeedback();
  for (const r of w.rides) feedback.add(20, 100, [{type:"queuing_ages",item:r.id}], {hungry:false, thirsty:false});
  w.guests.retention = feedback.result();
  const later = formatInspectReport("retention", w, 2);
  assert.match(later, /#5 .*long waits 1/);
  assert.doesNotMatch(later, /Happiness bar|Cash:|Next:/);
});
