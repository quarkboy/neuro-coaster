import assert from "node:assert/strict";
import { RideType, TrackElemType as E } from "@neuro-coaster/protocol";
import { recordDirectActions, withMotorSession } from "../tests/helpers/motor-session.ts";

// Use parks where the vehicles are already researched. Keep this independent
// of the headless fixture, which can place a loaded vehicle directly.
for (const [rideType, name, scenario, required] of [
  [RideType.HEARTLINE_TWISTER_COASTER, "Heartline", "Extreme Heights.SC6",
    [E.HEARTLINE_TRANSFER_UP, E.HEARTLINE_TRANSFER_DOWN, E.LEFT_HEARTLINE_ROLL]],
  [RideType.REVERSE_FREEFALL_COASTER, "Freefall", "Future - Future World.SC6",
    [E.REVERSE_FREEFALL_SLOPE, E.REVERSE_FREEFALL_VERTICAL]],
  [RideType.AIR_POWERED_VERTICAL_COASTER, "Thrust", "Future - Future World.SC6",
    [E.REVERSE_FREEFALL_SLOPE, E.REVERSE_FREEFALL_VERTICAL]],
] as const) {
  await withMotorSession({
    agentId: "special-test", agentName: "Special Test", scenario,
    ipcPort: 21728, hostPort: 11728, userDir: "run/test-special-" + rideType,
  }, async ({ client, engine, motor }) => {
    // This test ends at opening. Patrol maintenance has a separate motor test.
    engine.work.deferPatrols = () => {};
    const category = "custom_coaster";
    const world = await engine.refreshWorld();
    const catalog = await engine.listBuildCatalog(category, world);
    const item = catalog.find(o => o.rideItem?.rideType === rideType);
    assert.ok(item, name);
    const menu = await engine.proposeSites(category, item, world);
    await engine.endPlacement();
    const [site] = [...menu.proposals].sort((a, b) => a.cost - b.cost);
    assert.ok(site, menu.feedback);
    const direct = recordDirectActions(client);
    const start = await engine.commitSite({ ...menu, menuId: 1, category }, site, { name });
    assert.ok(start.ok, start.message);
    const mark = await motor.actionMark();
    const added = await engine.addCoasterElement(1);
    assert.ok(added.ok && added.draft?.isClosed, added.message);
    const placed = (await motor.actionsSince(mark)).filter(e => e.ok && e.action === "trackplace");
    for (const type of required) assert.ok(placed.some(e => e.args.trackType === type), name + " missing " + type);
    const finish = await engine.finishCoaster({ name, openImmediately: true });
    assert.ok(finish.ok, finish.message);
    assert.equal((await client.getRides()).find(r => r.name === name)?.status, "open");
    assert.ok(!direct.includes("trackplace") && !direct.includes("ridesetsetting"), direct.join(", "));
    console.log(finish.message);
  });
}
