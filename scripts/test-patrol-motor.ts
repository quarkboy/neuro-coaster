import assert from "node:assert/strict";
import { withMotorSession } from "../tests/helpers/motor-session.ts";

await withMotorSession(
  {
    agentId: "patrol-test",
    agentName: "Patrol Test",
    ipcPort: 19776,
    hostPort: 11776,
    userDir: "run/test-patrol-motor",
  },
  async ({ client, engine, motor, stage }) => {
    await engine.refreshWorld();
    const hire = await client.executeBatch(
      [0, 1].map((staffType) => ({
        action: "staffhire",
        args: { autoPosition: true, staffType, costumeIndex: 0, staffOrders: staffType ? 3 : 7 },
      })),
      true,
    );
    assert.ok(hire.results.every((r) => r.ok));
    client.executeBatch = async () => assert.fail("Direct patrol fallback");
    for (const role of ["handyman", "mechanic"]) {
      const id = (await client.getStaff()).find((s) => s.staffType === role)!.id;
      for (const [mode, size, left] of [
        [0, 6, 36],
        [1, 4, 20],
        [1, 6, 0],
      ]) {
        const mark = await motor.actionMark();
        const args = { id, mode, x1: 40 * 32, x2: (39 + size) * 32, y1: 40 * 32, y2: (39 + size) * 32 };
        const result = await stage.performActions([{ action: "staffsetpatrolarea", args }], true);
        assert.ok(result.results[0]?.ok);
        const actions = (await motor.actionsSince(mark)).filter((e) => e.action === "staffsetpatrolarea");
        assert.ok(actions.length && actions.every((e) => e.ok && e.args.mode === mode));
        if (left) {
          assert.equal(actions.length, 1);
          for (const [key, value] of Object.entries(args)) assert.equal(actions[0].args[key], value);
        }
        const actual = (await client.getStaff()).find((s) => s.id === id)?.patrol;
        assert.equal(actual?.length, left);
        console.log(role, mode ? "erase" : "paint", actions.length, "native actions,", left, "tiles left");
      }
    }
  },
);
