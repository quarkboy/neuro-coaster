import assert from "node:assert/strict";
import { PeepPickupType } from "@neuro-coaster/protocol";
import { withMotorSession } from "../tests/helpers/motor-session.ts";

const save = process.argv.slice(2).find((arg) => arg !== "--visible");
assert.ok(save, "Supply a park save with several reachable litter items.");

await withMotorSession(
  {
    agentId: "cleanup-test",
    agentName: "Cleanup Test",
    ipcPort: 21561,
    hostPort: 21461,
    userDir: "run/test-cleanup-motor",
    save,
  },
  async ({ client, engine, motor, stage }) => {
    const planned: unknown[][] = [];
    const perform = stage.performActions.bind(stage);
    stage.performActions = (calls, ...rest) => {
      for (const { action, args } of calls) {
        if (action === "peeppickup" && args.type === PeepPickupType.PLACE) planned.push([args.x, args.y, args.z]);
      }
      return perform(calls, ...rest);
    };
    const view = await engine.refreshWorld();
    client.executeBatch = async (calls) => assert.fail("Direct fallback: " + JSON.stringify(calls[0]));
    // Supply a recovery save with several reachable litter items.
    const mark = await motor.actionMark();
    const result = await engine.manageStaff({ action: "hire_cleanup", world: view });
    const entries = await motor.actionsSince(mark);
    console.log(
      result.message,
      entries.map((e) => e.action),
    );
    assert.ok(result.ok, result.message);
    assert.equal(entries.filter((e) => e.action === "staffhire").length, 1);
    const handyman = entries.find((e) => e.action === "staffhire" && e.ok)?.peep;
    assert.equal(typeof handyman, "number");
    const moves = entries.filter((e) => e.action === "peeppickup" && e.args.type !== PeepPickupType.CANCEL);
    assert.ok(moves.length >= 4);
    assert.equal(moves.length % 2, 0);
    for (const [index, entry] of moves.entries()) {
      assert.ok(entry.ok);
      assert.equal(entry.args.id, handyman);
      assert.equal(entry.args.type, index % 2 === 0 ? PeepPickupType.PICKUP : PeepPickupType.PLACE);
    }
    assert.match(result.message, /[1-9] targeted items gone/);
    assert.doesNotMatch(result.message, /interrupted|blocked/i);
    assert.deepEqual(moves.filter(e => e.args.type === PeepPickupType.PLACE)
      .map(({ args }) => [args.x, args.y, args.z]), planned);
    await stage.settle();
    assert.equal((await motor.uiState())?.tool, null);
  },
);
