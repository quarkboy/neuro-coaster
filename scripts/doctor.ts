import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { PROTOCOL_VERSION } from "../packages/protocol/src/index.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const pin = fs.readFileSync(path.join(config.rootDir, "openrct2/PIN.txt"), "utf8").trim();
  console.log(`[doctor] Pinned OpenRCT2: ${pin}`);

  const requiredPaths = [
    ["openrct2-cli", config.openrct2CliBin],
    ["openrct2 (GUI)", config.openrct2GuiBin],
    ["OpenRCT2 data", config.openrct2DataPath],
    ["RCT2 data", path.join(config.rct2DataPath, "Data")],
    ["Default scenario", config.defaultScenario],
    ["Plugin bundle", config.pluginBundlePath],
  ] as const;

  for (const [label, target] of requiredPaths) {
    if (!fs.existsSync(target)) {
      throw new Error(`Missing ${label}: ${target}`);
    }
    console.log(`[doctor] OK ${label}: ${target}`);
  }

  const doctorUserDir = path.join(config.rootDir, "run/doctor-user");
  const launcher = new OpenRct2Launcher(config);
  const ipcPort = 19754;
  const hostPort = 11798;
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 10_000 });

  try {
    launcher.start({
      headless: true,
      userDataPath: doctorUserDir,
      ipcPort,
      hostPort,
    });
    await client.connect();

    const ping = await client.ping();
    assert.equal(ping.protocolVersion, PROTOCOL_VERSION);
    assert.equal(ping.hasUi, false);
    console.log(`[doctor] OK ping: api=${ping.apiVersion}, park="${ping.parkName}"`);

    const snap = await client.getSnapshot();
    assert.equal(snap.mapSize.x > 0, true);
    console.log(`[doctor] OK snapshot: cash=${snap.cash}, guests=${snap.guests}, map=${snap.mapSize.x}x${snap.mapSize.y}`);

    const batch = await client.queryBatch([
      { action: "parksetloan", args: { value: snap.bankLoan + 1000 } },
      { action: "footpathplace", args: { x: 0, y: 0, z: 0 } },
    ]);
    assert.equal(batch.results.length, 2);
    assert.equal(batch.results[0]?.ok, true);
    assert.equal(batch.results[1]?.ok, false);
    assert.equal(typeof batch.results[1]?.exception, "string");
    console.log("[doctor] OK query_batch (valid action + safe malformed-arg try/catch)");

    const cam = await client.focusCamera({ x: 320, y: 320 });
    assert.equal(cam.applied, false);
    assert.equal(cam.reason, "headless");
    console.log("[doctor] OK focus_camera headless guard");
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(doctorUserDir, { recursive: true, force: true });
  }

  console.log("[doctor] ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error("[doctor] FAILED:", err);
  process.exit(1);
});
