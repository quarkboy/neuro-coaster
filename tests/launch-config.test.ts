import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig, parseMotorSpeedText } from "../packages/orchestrator/src/config.ts";
import { SessionController, type ConsoleStateSnapshot, type MotorStatus } from "../packages/orchestrator/src/console/controller.ts";
import { renderConsoleHtml } from "../packages/orchestrator/src/console/ui.html.ts";
import { ParkDirector } from "../packages/orchestrator/src/director/park-director.ts";
import { NeuroClient } from "../packages/orchestrator/src/neuro/client.ts";
import { SettingsStore } from "../packages/orchestrator/src/session/settings.ts";
import { StubDirectorEngine } from "./helpers/stub-engine.ts";

const ENV_KEYS = ["OPENRCT2_BIN", "OPENRCT2_CLI_BIN", "MOTOR_SPEED"] as const;

/** Runs `body` in an empty project root, with the variables under test cleared from the real environment. */
function inTempRoot(body: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "neuro-coaster-config-"));
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of ENV_KEYS) delete process.env[key];
  try {
    body(root);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("loadConfig prefers the patched build once it exists, and an explicit OPENRCT2_BIN over both", () => {
  inTempRoot((root) => {
    const patched = path.join(root, "vendor/openrct2-build/openrct2");
    const patchedCli = path.join(root, "vendor/openrct2-build/openrct2-cli");

    const stock = loadConfig({ rootDir: root });
    assert.equal(stock.openrct2GuiBinSource, "stock");
    assert.equal(stock.openrct2GuiBin, path.join(root, "vendor/openrct2-app/usr/bin/openrct2"));
    assert.equal(stock.openrct2PatchedGuiBin, patched);
    assert.equal(stock.openrct2CliBinSource, "stock");
    assert.equal(stock.openrct2CliBin, path.join(root, "vendor/openrct2-app/usr/bin/openrct2-cli"));
    assert.equal(stock.openrct2PatchedCliBin, patchedCli);
    assert.equal(stock.motorSpeed, 1);

    fs.mkdirSync(path.dirname(patched), { recursive: true });
    fs.writeFileSync(patched, "");
    fs.writeFileSync(patchedCli, "");
    const built = loadConfig({ rootDir: root });
    assert.equal(built.openrct2GuiBinSource, "patched");
    assert.equal(built.openrct2GuiBin, patched);
    assert.equal(built.openrct2CliBinSource, "patched");
    assert.equal(built.openrct2CliBin, patchedCli);

    fs.writeFileSync(
      path.join(root, ".env"),
      'OPENRCT2_BIN="./somewhere/openrct2"\nOPENRCT2_CLI_BIN="./somewhere/openrct2-cli"\nMOTOR_SPEED=2.5\n',
    );
    const configured = loadConfig({ rootDir: root });
    assert.equal(configured.openrct2GuiBinSource, "configured");
    assert.equal(configured.openrct2GuiBin, path.join(root, "somewhere/openrct2"));
    assert.equal(configured.openrct2CliBinSource, "configured");
    assert.equal(configured.openrct2CliBin, path.join(root, "somewhere/openrct2-cli"));
    assert.equal(configured.motorSpeed, 2.5);

    // A flag (an override) beats the file.
    assert.equal(loadConfig({ rootDir: root, motorSpeed: 0 }).motorSpeed, 0);

    fs.writeFileSync(path.join(root, ".env"), "MOTOR_SPEED=fast\n");
    assert.throws(() => loadConfig({ rootDir: root }), /MOTOR_SPEED expects a number from 0 to 4/);
  });
});

test("motor speed typed by a person: 0 to 4, anything else is refused with the source named", () => {
  assert.equal(parseMotorSpeedText("0", "--motor-speed"), 0);
  assert.equal(parseMotorSpeedText("0.25", "--motor-speed"), 0.25);
  assert.equal(parseMotorSpeedText("4", "--motor-speed"), 4);
  for (const bad of ["", " ", "-1", "4.5", "fast", "NaN", "Infinity"]) {
    assert.throws(() => parseMotorSpeedText(bad, "--motor-speed"), /--motor-speed expects/, `"${bad}"`);
  }
});

test("the launcher's config.ini uncaps the frame rate and keeps the settings the cursor relies on", () => {
  inTempRoot((root) => {
    const bundle = path.join(root, "plugin.js");
    fs.writeFileSync(bundle, "// plugin");
    const userDataPath = path.join(root, "user");
    new OpenRct2Launcher(loadConfig({ rootDir: root, pluginBundlePath: bundle })).prepareUserDataDir({ userDataPath, ipcPort: 12345 });

    const ini = fs.readFileSync(path.join(userDataPath, "config.ini"), "utf8");
    for (const line of ["uncap_fps = true", "auto_staff = true", "edge_scrolling = false"]) {
      assert.equal(ini.includes(line), true, line);
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(userDataPath, "plugin.store.json"), "utf8")).neuroCoaster.ipcPort, 12345);
  });
});

test("the console reports what the cursor is doing, pushes changes as they happen, and sets its speed", async () => {
  const neuro = new NeuroClient({ wsUrl: "ws://127.0.0.1:1", reconnectDelayMs: 60_000 });
  const settings = new SettingsStore({ motorSpeed: 1.3 });
  const director = new ParkDirector(neuro, new StubDirectorEngine(), { settings });

  // A session with no motor at all (headless) shows it as off.
  const bare = new SessionController({ director, settings, neuro });
  assert.deepEqual(bare.getStateSnapshot().motor, { state: "off", reason: "headless" });
  bare.dispose();

  let status: MotorStatus = { state: "ready", version: 3, management: true };
  const controller = new SessionController({ director, settings, neuro, getMotorStatus: () => status });
  const pushed: ConsoleStateSnapshot[] = [];
  const unsubscribe = controller.onStateChange((state) => pushed.push(state));
  try {
    assert.equal(controller.getStateSnapshot().motor.state, "ready");
    assert.equal(controller.getStateSnapshot().settings.motorSpeed, 1.3);

    // The motor starts work between two refreshes: the console hears about it without one.
    status = { ...status, state: "working" };
    await waitFor(() => pushed.some((s) => s.motor.state === "working"));
    status = { ...status, state: "ready" };
    await waitFor(() => pushed.at(-1)?.motor.state === "ready");

    // The slider: a well-formed speed is applied, anything else is ignored.
    assert.equal((await controller.updateSettings({ motorSpeed: 2 })).settings.motorSpeed, 2);
    assert.equal(settings.get().motorSpeed, 2);
    assert.equal((await controller.updateSettings({ motorSpeed: 0 })).settings.motorSpeed, 0);
    for (const bad of [-1, 9, "2", null]) {
      assert.equal((await controller.updateSettings({ motorSpeed: bad })).settings.motorSpeed, 0);
    }
    // Another setting changing leaves the speed alone (the page only sends it when the slider moved).
    assert.equal((await controller.updateSettings({ hudVisible: false })).settings.motorSpeed, 0);
  } finally {
    unsubscribe();
    controller.dispose();
    neuro.close();
  }

  const html = renderConsoleHtml();
  for (const id of ['id="b-motor"', 'id="t-motor"', 'min="0" max="3" step="0.25"']) {
    assert.equal(html.includes(id), true, id);
  }
});

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
