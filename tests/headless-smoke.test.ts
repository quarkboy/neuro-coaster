import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PROTOCOL_VERSION, decodeMapTiles } from "@neuro-coaster/protocol";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";

test("headless OpenRCT2 loads neuro-coaster plugin and handles IPC round-trips", async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-headless-user");
  const ipcPort = 19853;
  const hostPort = 11899;

  const launcher = new OpenRct2Launcher(config);
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 10_000 });

  try {
    launcher.start({
      headless: true,
      userDataPath: testUserDir,
      ipcPort,
      hostPort,
    });
    await client.connect();

    const ping = await client.ping();
    assert.equal(ping.protocolVersion, PROTOCOL_VERSION);
    assert.equal(ping.hasUi, false);
    assert.equal(ping.gameMode, "normal");
    assert.equal(ping.parkName, "Crazy Castle");

    // The motor is a GUI feature: headless, it reports itself absent and animates nothing.
    assert.deepEqual(await client.request("motor_capabilities", {}), { available: false, reason: "headless" });
    assert.deepEqual(await client.request("motor_cursor", { id: 1, path: [{ x: 10, y: 10, durationMs: 100 }] }), {
      accepted: false,
      reason: "headless",
    });
    assert.deepEqual(await client.request("motor_inspect_window", { kind: "finances" }), { window: null });
    assert.deepEqual(await client.request("motor_cancel", {}), { cancelled: [] });
    await assert.rejects(client.request("motor_cursor", { id: 2, path: [{ x: Number.NaN, y: 0, durationMs: 1 }] }), /BAD_PARAMS|finite/);

    const snap = await client.getSnapshot();
    assert.equal(snap.mapSize.x, 100);
    assert.equal(snap.mapSize.y, 100);
    assert.equal(snap.cash, 100000);

    const rides = await client.getRides();
    assert.equal(Array.isArray(rides), true);

    const rideObjects = await client.getObjects("ride");
    assert.equal(rideObjects.objects.length > 0, true);

    // Query valid loan change, invalid out-of-bounds footpath, and malformed args.
    const batch = await client.queryBatch([
      { action: "parksetloan", args: { value: snap.bankLoan + 1000 } },
      {
        action: "footpathplace",
        args: {
          x: 32 * 25,
          y: 32 * 25,
          z: 14 * 8,
          direction: 255,
          object: 0,
          railingsObject: 0,
          slopeType: 0,
          slopeDirection: 0,
          constructFlags: 0,
        },
      },
      { action: "footpathplace", args: { x: 0 } },
    ]);

    assert.equal(batch.results.length, 3);
    assert.equal(batch.results[0]?.ok, true);
    assert.equal(batch.results[1]?.ok, false);
    assert.equal(batch.results[1]?.error, 2);
    assert.equal(batch.results[2]?.ok, false);
    assert.equal(typeof batch.results[2]?.exception, "string");

    // Execute a reversible speed change and verify snapshot updates.
    const exec = await client.executeBatch([
      { action: "gamesetspeed", args: { speed: 4 } },
    ]);
    assert.equal(exec.completedCount, 1);
    assert.equal(exec.results[0]?.ok, true);
    const afterSpeed = await client.ping();
    assert.equal(afterSpeed.gameSpeed, 4);

    // Map tiles arrive as columnar arrays for exactly the requested rectangle.
    const wire = await client.getMapTiles({ x0: 40, y0: 45, width: 6, height: 3 });
    assert.deepEqual(
      { mapWidth: wire.mapWidth, x0: wire.x0, y0: wire.y0, width: wire.width, height: wire.height },
      { mapWidth: 100, x0: 40, y0: 45, width: 6, height: 3 },
    );
    assert.equal(wire.surfaceZ.length, 18);
    const decoded = decodeMapTiles(wire);
    assert.deepEqual({ x: decoded[7].x, y: decoded[7].y }, { x: 41, y: 46 });
    assert.equal(decoded.every((t) => t.surfaceZ > 0), true);

    // UI calls return cleanly in headless mode.
    assert.deepEqual(await client.setHighlight([{ x: 40, y: 45 }]), { applied: false, reason: "headless" });
    const cam = await client.focusCamera({ x: 320, y: 320 });
    assert.deepEqual(cam, { applied: false, reason: "headless" });

    const hud = await client.updateHud({
      mode: "IDLE",
      status: "Test",
      lines: ["line 1"],
    });
    assert.deepEqual(hud, { applied: false, reason: "headless" });
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(testUserDir, { recursive: true, force: true });
  }
});
