import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { PROTOCOL_VERSION } from "@neuro-coaster/protocol";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { formatInspectReport, formatParkBrief } from "../packages/orchestrator/src/director/presenter.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { makeStubWorld, StubDirectorEngine } from "./helpers/stub-engine.ts";
import { MockNeuroServer } from "./helpers/mock-neuro-server.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("remote bundle starts only after day, breakdown and crash hooks are available", () => {
  const source = fs.readFileSync("dist/plugin/neuro-coaster.js", "utf8");
  const messages: string[] = [];
  let starts = 0;
  function load(reject?: string) {
    const hooks = new Map<string, (e: unknown) => void>();
    vm.runInNewContext(source, {
      registerPlugin(plugin: { type: string; main(): void }) {
        assert.equal(plugin.type, "remote");
        plugin.main();
      },
      date: { year: 4, month: 1, day: 15 },
      map: { getEntity: () => ({ type: "car", ride: 7 }) },
      context: {
        mode: "normal", sharedStorage: { get: () => undefined },
        subscribe(name: string, callback: (e: unknown) => void) {
          if (name === "map.changed" || name === reject) throw Error("unsupported " + name);
          assert.ok(!hooks.has(name));
          hooks.set(name, callback);
        },
      },
      network: { createListener: () => ({
        on(_event: string, connect: (socket: unknown) => void) {
          connect({ on() {}, write(msg: string) { messages.push(msg); } });
        },
        listen() { starts++; },
      }) },
    });
    return hooks;
  }
  assert.throws(() => load("vehicle.crash"), /unsupported vehicle.crash/);
  assert.equal(starts, 0);
  for (let i = 0; i < 2; i++) {
    const hooks = load();
    hooks.get("interval.day")!({});
    hooks.get("ride.breakdown")!({ rideId: 7, breakdownReason: "brakes" });
    hooks.get("vehicle.crash")!({ id: 21, crashIntoType: "land" });
    assert.deepEqual(messages.splice(0).map(m => JSON.parse(m)).map(m => [m.event, m.payload]), [
      ["day_changed", { year: 4, month: 1, day: 15 }],
      ["ride_breakdown", { rideId: 7, breakdownReason: "brakes" }],
      ["vehicle_crash", { entityId: 21, rideId: 7, crashIntoType: "land" }],
    ]);
  }
});

test("reports distinguish deadlines, sustained rating requirements and financial goals", () => {
  const w = makeStubWorld();
  const s = w.snapshot;
  s.rating = 594;
  s.guests = 1803;
  Object.assign(s.scenario, { objectiveGuests: 1500, objectiveYear: 4 });
  for (const msg of [formatParkBrief(w), formatInspectReport("scenario", w)]) {
    assert.match(msg, /Mar 1, Yr 1/);
    assert.match(msg, /1803\/1500 \(303 above\).*594\/600 \(6 short\).*October, Year 4/);
    assert.doesNotMatch(msg, /parkValue=/);
  }
  s.scenario.objectiveType = "guestsAndRating";
  assert.match(formatParkBrief(w), /594\/700.*four weeks/);
  s.scenario.objectiveType = "monthlyFoodIncome";
  s.scenario.objectiveMonthlyIncome = 12000;
  assert.match(formatInspectReport("scenario", w), /profit after stock costs.*\$1200/);
  s.scenario.objectiveType = "repayLoanAndParkValue";
  s.scenario.objectiveParkValue = 200000;
  assert.match(formatParkBrief(w), /repay remaining \$10000.*\$20000/);
  assert.doesNotMatch(formatParkBrief(w), /October/);
});

test("a falling rating warns before failure and offers inspection even above 450", async () => {
  const srv = await MockNeuroServer.start();
  const neuro = new NeuroClient({ wsUrl: `ws://127.0.0.1:${srv.port}` });
  const engine = new StubDirectorEngine();
  const s = engine.world.snapshot;
  s.rating = 810;
  s.guests = 510;
  const d = new ParkDirector(neuro, engine);
  try {
    await d.start();
    s.rating = 730;
    await d.checkWorldTriggers();
    await d.checkWorldTriggers();
    await srv.waitForFrame(f => String(f.data?.message).includes("falling towards"));
    assert.equal(srv.frames.filter(f => String(f.data?.message).includes("falling towards")).length, 1);
    assert.equal(d.getActiveCrisis(), null);
    s.rating = 594;
    await d.checkWorldTriggers();
    assert.equal(d.getActiveCrisis()?.kind, "low_rating");
    assert.equal(d.getActiveCrisis()?.defaultChoice, 2);
    assert.match(d.getActiveCrisis()!.summary, /594.*600/);
    await d.handlePluginEvent({ v: PROTOCOL_VERSION, type: "evt", event: "ride_breakdown",
      payload: { rideId: 9, breakdownReason: "brakes" } });
    await srv.waitForFrame(f => String(f.data?.message).includes("Ride #9 broke down"));
    assert.equal(d.getActiveCrisis()?.kind, "low_rating");
    s.date.year = s.scenario.objectiveYear;
    s.date.month = 7;
    s.guests = 390;
    await d.checkWorldTriggers();
    await srv.waitForFrame(f => String(f.data?.message).includes("Final month") &&
      String(f.data?.message).includes("Attendance fell below target"));
    s.scenario.status = "failed";
    await d.checkWorldTriggers();
    await srv.waitForFrame(f => String(f.data?.message).includes("Scenario failed"));
  } finally {
    d.stop();
    neuro.close();
    await srv.close();
  }
});

test("pinned OpenRCT2 delivers each day and refreshes the SDK brief", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-awareness", ipcPort: 19881, hostPort: 11881,
    scenarioPath: path.resolve("vendor/rct2/Scenarios/Crazy Castle.SC6") }, async ({ session, srv }) => {
    const days: number[] = [];
    const off = session.ipc.onEvent(e => { if (e.event === "day_changed") days.push(e.payload.day); });
    try {
      await srv.waitForFrame(f => String(f.data?.message).includes("rating 500/600") || String(f.data?.message).includes("/1500"));
      // Refreshes follow sent history. Advancing the calendar alone cannot trigger one.
      const before = srv.frames.length;
      const { briefRefreshTokens, sinceBrief } = session.director.getTokenUsage();
      assert.ok(briefRefreshTokens > sinceBrief);
      session.neuro.sendContext("test".repeat(briefRefreshTokens - sinceBrief), true);
      const brief = await srv.waitForFrame(f => f.command === "context" && f.data?.silent === true &&
        String(f.data.message).includes("Since last brief"), before);
      assert.doesNotMatch(String(brief.data?.message), /Controls:|Park ops:/);
      await session.engine.setPaused(false);
      await session.engine.setGameSpeed(4);
      const deadline = Date.now() + 55000;
      let answered = 0;
      while (days.length < 15 && Date.now() < deadline) {
        const crisis = session.director.getActiveCrisis();
        if (crisis && crisis.eventId !== answered) {
          answered = crisis.eventId;
          srv.sendAction("decline-" + answered, "resolve_event", { event_id: answered, choice: 2 });
        }
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(days.length >= 15, "expected at least 15 day events");
      assert.deepEqual(days.slice(0, 15), Array.from({length: 15}, (_, i) => days[0] + i));
      assert.ok(!session.launcher.getRecentLogs().some(l => l.includes("Hook type not available")));
      const snapshot = await session.ipc.getSnapshot();
      assert.ok(snapshot.attendance && snapshot.attendance.weeks.length >= 1);
      assert.ok(Array.isArray(snapshot.attendance.campaigns), "marketing patch missing");
      const start = srv.frames.length;
      srv.sendAction("inspect-flow", "inspect_park", { topic: "attendance" });
      await srv.waitForFrame(f => f.command === "context" &&
        String(f.data?.message).includes("Full weeks since observation began"), start);
      srv.sendAction("inspect-retention", "inspect_park", { topic: "retention" });
      await srv.waitForFrame(f => f.command === "context" &&
        /Happiness bar|No guests in the park to survey/.test(String(f.data?.message)), start);
    } finally { off(); }
  });
});
