import assert from "node:assert/strict";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { requireNative } from "../tests/helpers/motor-checks.ts";

await withMotorSession(
  {
    agentId: "path-test",
    agentName: "Path Test",
    ipcPort: 21633,
    hostPort: 11633,
    userDir: "run/test-path-motor",
  },
  async ({ client, engine, motor }) => {
    const before = await engine.listPaths();
    const detour = before.detours[0];
    assert.ok(detour && detour.gates.length > 1);
    requireNative({ client });
    const mark = await motor.actionMark();
    const result = await engine.managePaths("close", detour.id);
    console.log(
      result.message,
      (await motor.actionsSince(mark)).map((e) => e.action),
    );
    assert.ok(result.ok, result.message);
    const after = await engine.listPaths();
    assert.equal(after.active, before.active - detour.count);
    assert.equal(after.signed.length, detour.gates.length);
    for (const f of after.signed) {
      const r = await engine.managePaths("reopen", String(f.bannerId));
      assert.ok(r.ok, r.message);
    }
    assert.equal((await engine.listPaths()).active, before.active);
    const toggles = (await motor.actionsSince(mark)).filter((e) => e.action === "bannersetstyle");
    assert.equal(toggles.length, detour.gates.length * 2);
    for (const gate of after.signed) {
      const changes = toggles.filter((e) => e.ok && e.args.id === gate.bannerId);
      assert.equal(changes.length, 2, "one closure and one reopening per banner");
    }
    console.log("Reopened all signs.");
  },
);
