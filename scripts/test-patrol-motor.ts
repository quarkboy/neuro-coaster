import assert from "node:assert/strict";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { requireNative } from "../tests/helpers/motor-checks.ts";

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
    await engine.setGameSpeed(3);
    requireNative({ client });
    for (const role of ["handyman", "mechanic"]) {
      const id = (await client.getStaff()).find((s) => s.staffType === role)!.id;
      for (const [mode, size, left] of [
        [0, 6, 36],
        [1, 4, 20],
        [2, 6, 0],
      ]) {
        const mark = await motor.actionMark();
        const args = { id, mode, x1: 40 * 32, x2: (39 + size) * 32, y1: 40 * 32, y2: (39 + size) * 32 };
        const result = await stage.performActions([{ action: "staffsetpatrolarea", args }], true);
        assert.ok(result.results[0]?.ok);
        const actions = (await motor.actionsSince(mark)).filter((e) => e.action === "staffsetpatrolarea");
        assert.ok(actions.length && actions.every((e) => e.ok && e.args.mode === mode));
        if (mode === 2) assert.equal(actions.length, 1, "clear patrol uses one dropdown action");
        if (left) {
          assert.equal(actions.length, 1);
          for (const [key, value] of Object.entries(args)) assert.equal(actions[0].args[key], value);
        }
        const actual = (await client.getStaff()).find((s) => s.id === id)?.patrol;
        assert.equal(actual?.length, left);
        console.log(role, mode ? "erase" : "paint", actions.length, "native actions,", left, "tiles left");
      }
    }

    // Lose the native window between two sizes. The first square must
    // survive recovery without a second click toggling it back off.
    const id = (await client.getStaff()).find(s => s.staffType === "handyman")!.id;
    const project = motor.projectPatrol.bind(motor);
    let interrupted = false;
    motor.projectPatrol = async points => {
      if (!interrupted && (await motor.uiState())?.land?.size === 3) {
        assert.ok(await motor.closeWindow("patrol_area"));
        interrupted = true;
      }
      return project(points);
    };
    const calls = [[40, 6], [50, 3], [55, 1]].map(([x, size]) => ({
      action: "staffsetpatrolarea",
      args: { id, mode: 0, x1: x * 32, x2: (x + size - 1) * 32, y1: 40 * 32, y2: (39 + size) * 32 },
    }));
    const mark = await motor.actionMark();
    const painted = await stage.performActions(calls, true);
    assert.ok(interrupted);
    assert.ok(painted.results.every(r => r.ok));
    const actions = (await motor.actionsSince(mark)).filter(e => e.action === "staffsetpatrolarea");
    assert.equal(actions.length, calls.length);
    for (const [i, call] of calls.entries()) {
      for (const [key, value] of Object.entries(call.args)) assert.equal(actions[i].args[key], value);
    }
    assert.equal((await client.getStaff()).find(s => s.id === id)?.patrol?.length, 46);
    assert.equal((await motor.uiState())?.patrolStaffId, undefined);
    console.log("Recovered interrupted patrol with 46 tiles in three native actions.");
  },
);
