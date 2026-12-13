import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { PROTOCOL_VERSION } from "../packages/protocol/src/index.ts";
import { loadConfig, type AppConfig } from "../packages/orchestrator/src/config.ts";

/**
 * The patched build is optional (without it `watch` runs the stock game and applies actions
 * directly), so nothing here fails the doctor: it says what `watch` will run and what to do
 * if that is not the current patched build.
 */
function reportPatchedBuild(config: AppConfig): void {
  const rel = (p: string): string => path.relative(config.rootDir, p) || ".";
  const builtGui = fs.existsSync(config.openrct2PatchedGuiBin);
  const builtCli = fs.existsSync(config.openrct2PatchedCliBin);
  const usingGui = { configured: "OPENRCT2_BIN", patched: "the patched build", stock: "the stock build" }[config.openrct2GuiBinSource];
  const usingCli = { configured: "OPENRCT2_CLI_BIN", patched: "the patched build", stock: "the stock build" }[config.openrct2CliBinSource];
  console.log(`[doctor] watch will run ${rel(config.openrct2GuiBin)} (${usingGui}); cursor speed ${config.motorSpeed === 0 ? "0 (instant)" : `${config.motorSpeed}x`}`);
  console.log(`[doctor] headless/bench will run ${rel(config.openrct2CliBin)} (${usingCli})`);

  if (!builtGui && !builtCli) {
    console.log("[doctor] NOTE no patched build: no on-screen cursor or scratch coaster sim. Build it with scripts/build-openrct2.sh");
    return;
  }
  if (config.openrct2GuiBinSource === "configured" && config.openrct2GuiBin !== config.openrct2PatchedGuiBin) {
    console.log(`[doctor] NOTE a patched GUI build exists at ${rel(config.openrct2PatchedGuiBin)} but OPENRCT2_BIN points elsewhere; unset it to use the patched build`);
  }
  if (config.openrct2CliBinSource === "configured" && config.openrct2CliBin !== config.openrct2PatchedCliBin) {
    console.log(`[doctor] NOTE a patched CLI build exists at ${rel(config.openrct2PatchedCliBin)} but OPENRCT2_CLI_BIN points elsewhere; unset it to use the patched build`);
  }

  const srcDir = path.join(config.rootDir, "vendor/openrct2-src");
  const patchDir = path.join(config.rootDir, "openrct2/patches");
  const patches = fs.readdirSync(patchDir).filter((f) => f.endsWith(".patch")).sort();
  const binaries = [config.openrct2PatchedGuiBin, config.openrct2PatchedCliBin]
    .filter(bin => fs.existsSync(bin))
    .map(bin => ({ bin, time: fs.statSync(bin).mtimeMs }));

  let current = builtGui && builtCli;
  if (!builtGui || !builtCli) {
    console.log("[doctor] NOTE only one patched binary exists; run scripts/build-openrct2.sh to build both openrct2 and openrct2-cli");
  }
  for (const name of patches) {
    const patch = path.join(patchDir, name);
    const applied = spawnSync("git", ["-C", srcDir, "apply", "--reverse", "--check", patch], { stdio: "ignore" }).status === 0;
    if (!applied) {
      console.log(`[doctor] NOTE ${name} is not what vendor/openrct2-src contains (patch updated, or local edits not exported). Run scripts/build-openrct2.sh`);
      current = false;
      continue;
    }
    // The CLI does not link openrct2-ui. Only shared sources need both binaries rebuilt.
    const touched = [...fs.readFileSync(patch, "utf8").matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m => m[1]!);
    for (const { bin, time } of binaries) {
      const stale = touched.filter(file => {
        if (bin === config.openrct2PatchedCliBin && file.startsWith("src/openrct2-ui/")) return false;
        const source = path.join(srcDir, file);
        return fs.existsSync(source) && fs.statSync(source).mtimeMs > time;
      });
      if (stale.length > 0) {
        console.log(`[doctor] NOTE ${rel(bin)} is older than ${stale.length} patched source file(s), e.g. ${stale[0]}. Run scripts/build-openrct2.sh`);
        current = false;
      }
    }
  }
  if (current) {
    console.log(`[doctor] OK patched build: ${rel(config.openrct2PatchedGuiBin)} + ${rel(config.openrct2PatchedCliBin)} match ${patches.join(", ")} (scripts/motor-selftest.sh exercises motor on screen)`);
  }
}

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

  reportPatchedBuild(config);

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

    const coasterCaps = await client.coasterCapabilities();
    if (config.openrct2CliBinSource === "patched") {
      assert.equal(coasterCaps.available, true);
      console.log(`[doctor] OK coaster_capabilities: available=true, version=${coasterCaps.version}`);
    } else {
      console.log(`[doctor] OK coaster_capabilities: available=${coasterCaps.available} (${coasterCaps.reason ?? "ok"})`);
    }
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
