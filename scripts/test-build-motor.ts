import assert from "node:assert/strict";
import { recordDirectActions, withMotorSession } from "../tests/helpers/motor-session.ts";

/** Exercise New Ride, flat placement, both huts and the handoff to Footpaths. */
await withMotorSession(
  {
    agentId: "build-test",
    agentName: "Build Test",
    ipcPort: 21710,
    hostPort: 11710,
    userDir: "run/test-build-motor",
  },
  async ({ client, engine, motor, stage }) => {
    const view = await engine.refreshWorld();
    const category = "gentle_ride";
    const [item] = await engine.listBuildCatalog(category, view);
    assert.ok(item);
    const menu = await engine.proposeSites(category, item, view);
    const [site] = menu.proposals;
    await engine.endPlacement();
    assert.ok(site, menu.feedback);

    const direct = recordDirectActions(client);
    const mark = await motor.actionMark();
    const result = await engine.commitSite({ ...menu, menuId: 1, category }, site, {
      name: "Roundabout",
      priceTenths: 17,
    });
    await stage.settle();
    const actions = (await motor.actionsSince(mark)).filter((e) => e.ok).map((e) => e.action);
    console.log(result.message, actions, direct);
    assert.ok(result.ok, result.message);
    assert.ok(actions.includes("ridecreate"));
    assert.ok(actions.includes("trackplace"));
    assert.equal(actions.filter((action) => action === "rideentranceexitplace").length, 2);
    assert.ok(actions.includes("footpathplace"));
    assert.ok(actions.includes("ridesetname"));
    assert.ok(actions.includes("ridesetprice"));
    assert.ok(actions.includes("ridesetstatus"));
    assert.deepEqual(direct, []);
    assert.equal(motor.captured, false);
    assert.ok(!(await motor.uiState())?.tool);
    assert.equal(await motor.inspectWindow("footpath"), null);
  },
);
