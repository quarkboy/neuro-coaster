import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { RideMode, RideModifyType } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("Infernal Views opens Cobra as a shuttle and attributes demolition to its agent", needsGame(), async () => {
  await withLiveDirector({
    userDir: "run/test-infernal-cobra", ipcPort: 19577, hostPort: 12142,
    scenarioPath: path.join(loadConfig().rct2DataPath, "Scenarios", "Infernal Views.SC6"),
  }, async ({ session: { director, engine, ipc }, srv }) => {
    const catalog = await engine.listBuildCatalog("prebuilt_coaster", await engine.refreshWorld());
    const cobra = catalog.find(item => item.td6Name === "Cobra");
    assert.ok(cobra);
    assert.ok(!catalog.some(item => item.td6Name === "Mutant Mouse"), "steel mouse cars cannot replace spinning cars");
    assert.ok(catalog.every(option => option.rideItem?.category === "rollercoaster"));
    srv.sendAction("scan", "start_build", { category: "prebuilt_coaster", item_number: cobra.number });
    await srv.waitForFrame(f => f.command === "actions/force", 0, 60000);
    const menu = director.getActiveMenu()!;
    const start = srv.frames.length;
    srv.sendAction("build", "choose_site", { menu_id: menu.menuId, choice: menu.proposals[0]!.choice, name: "Cobra" });
    await srv.waitForReady(start, 60000);
    const ride = (await ipc.getRides()).find(r => r.name === "Cobra");
    assert.equal(ride?.status, "open");
    assert.equal(ride?.operation?.mode, RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE);

    const secondStart = srv.frames.length;
    srv.sendAction("repeat", "start_build", { category: "prebuilt_coaster", item_number: cobra.number });
    await srv.waitForFrame(f => f.command === "actions/force", secondStart, 60000);
    const repeat = director.getActiveMenu()!;
    assert.ok(repeat.proposals[0]!.cost > 0);
    srv.sendAction("build-again", "choose_site", { menu_id: repeat.menuId, choice: 1, name: "Cobra" });
    await srv.waitForReady(secondStart, 60000);
    const both = await ipc.getRides();
    assert.equal(both.find(r => r.name === "Cobra 2")?.status, "open");
    assert.equal(both.find(r => r.id === ride.id)?.name, "Cobra");

    // Failed builds also use this rollback. Nested removals must belong to the same agent.
    const actors = new Set<string>();
    const unsubscribe = ipc.onEvent(evt => {
      if (evt.event === "map_dirty" && evt.payload.full) {
        for (const actor of evt.payload.actors ?? []) actors.add(actor.kind + ":" + actor.id);
      }
    });
    const result = await ipc.executeBatch([{ action: "ridedemolish", args: {
      ride: ride!.id, modifyType: RideModifyType.DEMOLISH,
    } }]);
    assert.equal(result.completedCount, 1);
    unsubscribe();
    assert.deepEqual([...actors], ["agent:neuro"]);
  });
});

test("Mutant Mouse loads above its exit with the correct spinning cars", needsGame(), async () => {
  await withLiveDirector({
    userDir: "run/test-mutant-mouse", ipcPort: 19329, hostPort: 11845,
    scenarioPath: path.join(loadConfig().rct2DataPath, "Scenarios", "Build your own Six Flags Park.SC6"),
  }, async ({ session: { director, engine, ipc }, srv }) => {
    const items = await engine.listBuildCatalog("prebuilt_coaster", await engine.refreshWorld());
    const mouse = items.find(item => item.td6Name === "Mutant Mouse");
    assert.ok(mouse?.rideItem);
    assert.equal(mouse.rideItem.legacyIdentifier?.trim(), "WMSPIN");
    srv.sendAction("scan", "start_build", { category: "prebuilt_coaster", item_number: mouse.number });
    await srv.waitForFrame(f => f.command === "actions/force", 0, 60000);
    const menu = director.getActiveMenu()!;
    const start = srv.frames.length;
    srv.sendAction("build", "choose_site", { menu_id: menu.menuId, choice: 1 });
    await srv.waitForReady(start, 60000);
    const ride = (await ipc.getRides()).find(r => r.name === "Mutant Mouse");
    assert.equal(ride?.status, "open");
    assert.equal(ride.operation?.objectIndex, mouse.rideItem.objectIndex);
    const [lower, upper] = ride.stations;
    assert.ok(lower.exit && upper.entrance);
    assert.equal(upper.z - lower.z, 32);
    const { pieces } = await ipc.getRideTracks(ride.id);
    assert.equal(pieces.filter(p => p.type === 256).length, 2);
  });
});
