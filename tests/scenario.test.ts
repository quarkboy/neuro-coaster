import { existsSync } from "node:fs";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { removalOrigin, trackRemoveCall } from "../packages/orchestrator/src/solver/track-steps.ts";

import test from "node:test";
import assert from "node:assert/strict";
import { withLiveDirector } from "./helpers/live-session.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { challenge, ledger, pace } from "../packages/orchestrator/src/director/scenario.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import path from "node:path";

test("Monthly targets distinguish ticket revenue and shop net, including negative stock entries", () => {
  const {snapshot:s} = makeStubWorld();
  s.ledger = [{tickets:3500,shopSales:500,shopStock:-100,foodSales:300,foodStock:-200}];
  s.scenario.objectiveMonthlyIncome = 5000;
  s.scenario.objectiveType = "monthlyFoodIncome";
  assert.match(ledger(s)[0],/combined net \$50.*\$450 short/);
  s.scenario.objectiveType = "monthlyRideIncome";
  assert.match(ledger(s)[0],/\$150 short/);
  s.scenario.objectiveType = "guestsAndRating";
  s.date.month = 1;
  s.rules = {warningDays:22,gatePrice:true,ridePrices:false,restrictions:[]};
  assert.match(pace(s),/7 days left/);
});

test("Long coaster checklist counts equal thresholds once per vehicle", () => {
  const {snapshot:s, research} = makeStubWorld();
  s.scenario.objectiveType = "10RollercoastersLength";
  s.scenario.objectiveLength = 1200;
  research.inventedRides = [1,2,3].map(objectIndex => ({objectIndex, category:"rollercoaster", rideType:1,name:"Trains",identifier:"a"}));
  const rides = [1,1,2,3].map((objectIndex,id) => ({id, operation:{objectIndex}, name:"ride",
    excitement:id===3?699:700,lengthMetres:id===2?1199:1200,status:"open"})) as Parameters<typeof challenge>[1];
  const rows = challenge(s,rides,research);
  assert.match(rows[0],/1\/10/);
  assert.match(rows[2],/duplicate/);
  assert.match(rows[3],/check length/);
  assert.match(rows[4],/low excitement/);
});

test("Factory Capers can open via SDK and respects the operator switch", async () => {
  await withLiveDirector({userDir:"run/gate-test",ipcPort:23761,hostPort:23762,
    scenarioPath:path.join(loadConfig().rct2DataPath,"Scenarios","Factory Capers.SC6")},async ({session,srv})=>{
    assert.equal((await session.ipc.getSnapshot()).parkOpen,false);
    await session.settings.update({allowParkOpening:false});
    srv.sendAction("off","open_park",{});
    const r = await srv.waitForFrame(f=>f.command==="action/result" && f.data?.id==="off");
    assert.equal(r.data?.success,false);
    await session.settings.update({allowParkOpening:true});
    srv.sendAction("on","open_park",{});
    await srv.waitForFrame(f=>f.command==="context" && String(f.data?.message).includes("Park opened."));
    assert.equal((await session.ipc.getSnapshot()).parkOpen,true);
  });
});

test("Undo uses the sequence zero base height on descending track", () => {
  const piece = {x:320, y:640, z:80, direction:0, type:99, hasChain:false};
  const origin = removalOrigin(piece, {type:99, beginZ:8, endZ:0, endX:0, endY:0,
    beginDirection:0, endDirection:2, elements:[{x:0,y:0,z:8}]});
  assert.equal(trackRemoveCall(origin).args.z,88);
  assert.equal(piece.z,80);
});

for (const [i, name] of ["Lucky Lake","Rainbow Summit","Electric Fields","Bumbly Bazaar","Infernal Views","Dark Age - Robin Hood","Dark Age - Castle"].entries()) {
  const scenarioPath = path.join(loadConfig().rct2DataPath, "Scenarios", name + ".SC6");
  test(name + " reports scenario rules and supports the appropriate actions", {
    skip: name.startsWith("Dark Age") && !existsSync(scenarioPath) && "Time Twister unavailable",
  }, async () => {
    await withLiveDirector({userDir:"run/scenario-test-"+i,ipcPort:13630+2*i,hostPort:13631+2*i,
      scenarioPath},async ({session,srv})=>{
      const s = await session.ipc.getSnapshot();
      assert.ok(s.rules);
      const actions = getStableActions({rules:s.rules});
      const finance = actions.find(a=>a.name==="manage_finances")!.schema!.properties;
      if (name === "Lucky Lake") {
        assert.deepEqual(Object.keys(finance), ["research_funding", "research_focus"]);
        assert.equal(s.ledger?.length,0);
      } else if (name === "Rainbow Summit") {
        assert.ok(!finance.ad_campaign && finance.park_entry_fee_dollars);
        assert.ok(s.rules.restrictions.includes("forbidHighConstruction"));
      } else if (name === "Electric Fields") {
        assert.ok(!finance.park_entry_fee_dollars && finance.ad_campaign && s.rules.ridePrices);
      } else {
        srv.sendAction("scenario","inspect_park",{topic:"scenario"});
        const frame = await srv.waitForFrame(f=>f.command==="context" && String(f.data?.message).startsWith("Scenario:"));
        const text = String(frame.data?.message);
        if (name === "Bumbly Bazaar") assert.match(text,/combined net .*short of monthly target/);
        else if (name === "Dark Age - Robin Hood") assert.match(text,/ride tickets .*short of monthly target/);
        else if (name === "Dark Age - Castle") assert.match(text,/Opening month grace period/);
        else assert.match(text,/1\/10.*\n.*counts/);
      }
    });
  });
}

test("operating balance includes admission and all recurring costs without double counting shop stock", () => {
  const {snapshot} = makeStubWorld();
  snapshot.ledger = [{gate:2500, tickets:0, shopSales:400, shopStock:-100, foodSales:250, foodStock:-50,
    running:-400, wages:-800, interest:-50, research:-150, marketing:-100}];
  assert.match(ledger(snapshot)[0], /net before construction and land \$150/);
});
