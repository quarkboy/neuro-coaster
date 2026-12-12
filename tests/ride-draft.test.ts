import assert from "node:assert/strict";
import test from "node:test";
import { RideType } from "@neuro-coaster/protocol";
import { withLiveDirector } from "./helpers/live-session.ts";

test("Neuro places live ride pieces, rejects stale and illegal edits, undoes and scraps or opens", async () => {
  await withLiveDirector({
    userDir: "run/test-ride-draft", ipcPort: 19968, hostPort: 11968,
    settings: { autoPauseOnModal: true },
  }, async ({session, srv}) => {
    const {director, engine, ipc} = session;
    let seq = 0;
    async function act(name: string, args: Record<string, unknown>, ok = true) {
      const id = "draft-" + (++seq);
      srv.sendAction(id, name, args);
      const result = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, 0, 15000);
      assert.equal(result.data?.success, ok, String(result.data?.message));
      await director.idle();
    }
    async function start(type: number) {
      const category = "custom_ride";
      const options = await engine.listBuildCatalog(category,await engine.refreshWorld());
      const item = options.find(o => o.rideItem?.rideType === type)!;
      await act("start_build",{category,item_number:item.number,design:"draft"});
      await act("choose_site",{menu_id:director.getActiveMenu()!.menuId,choice:1,name:"Neuro's Course"});
      assert.equal(director.getMode(),"RIDE_BUILDER");
      return director.getActiveRideDraft()!;
    }
    const edit = (piece: string, ok = true) =>
      act("edit_ride",{piece,step_id:director.getActiveRideDraft()!.stepId},ok);
    await act("edit_ride",{step_id:1,piece:"flat"},false);
    const tower = await start(RideType.OBSERVATION_TOWER);
    const track = async (rideId: number) => (await ipc.getRideTracks(rideId)).pieces;
    assert.equal((await track(tower.rideId)).length,1);
    await edit("undo",false);
    await edit("section");
    assert.equal((await track(tower.rideId)).length,2);
    await act("edit_ride",{piece:"section",step_id:tower.stepId},false);
    await edit("undo");
    assert.equal((await track(tower.rideId)).length,1);
    await edit("scrap");
    assert.equal(director.getMode(),"PARK_DIRECTOR");
    assert.ok(!(await ipc.getRides()).some(r => r.id === tower.rideId));

    const maze = await start(RideType.MAZE);
    await edit("e");
    await edit("undo");
    await edit("finish",false);
    for (const move of "eeesswwwsseee") await edit(move);
    await edit("finish");
    assert.equal(director.getMode(),"PARK_DIRECTOR");
    const opened = (await ipc.getRides()).find(r => r.id === maze.rideId);
    assert.equal(opened?.status,"open");
    assert.equal(opened.name,"Neuro's Course");
    assert.ok(opened.stations[0]?.hasEntrance && opened.stations[0].hasExit);

    const car = await start(RideType.CAR_RIDE);
    await edit("waterfall",false);
    await edit("tightR");
    await edit("undo");
    for (const piece of ["tightr","tunnel","flat","tightr","flat","flat","flat","flat","tightr","tunnel","flat","tightr"]) {
      await edit(piece);
    }
    assert.ok(director.getActiveRideDraft()?.choices.includes("finish"));
    // The chosen name belongs to the maze. A failed open must keep
    // the user's original track and undo only the newly placed doors and paths.
    const before = await track(car.rideId);
    await edit("finish");
    assert.equal(director.getMode(),"RIDE_BUILDER");
    assert.deepEqual(await track(car.rideId),before);
    await edit("undo");
    await act("edit_ride",{step_id:director.getActiveRideDraft()!.stepId,piece:"auto",name:"Park Cars"});
    assert.equal(director.getMode(),"PARK_DIRECTOR");
    assert.equal((await ipc.getRides()).find(r => r.id === car.rideId)?.status,"open");
  });
});
