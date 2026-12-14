import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { loadLaunch, saveLaunch, sdkAddress } from "../packages/orchestrator/src/launch-settings.ts";
import { browse, checkFolder, validateChoice } from "../packages/orchestrator/src/setup/choices.ts";
import { inspectInstallation, installationHints } from "../packages/orchestrator/src/setup/discovery.ts";
import { startSetup } from "../packages/orchestrator/src/setup/server.ts";

function installation(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Park setup "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function file(name: string, data: string | Buffer = "fixture") {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
    return full;
  }
  const header = Buffer.alloc(8);
  header.writeUInt32LE(29294);
  header.writeUInt32LE(4, 4);
  const sprites = file("game/data/G1.DAT", header);
  fs.truncateSync(sprites, 8 + 29294 * 16 + 4);
  const object = file("game/objdata/BASE.DAT");
  const assets = path.join(root, "game");
  const park = file("game/scenarios/Extras/Castle.SC6");
  const profile = path.join(root, "profile");
  const config = loadConfig({ rootDir: root, userDataPath: profile, defaultScenario: park, rct2DataPath: assets });
  const choice = { assets, park, player: "demo", sdk: "" } as const;
  return { root, profile, file, assets, park, sprites, object, config, choice };
}

test("mixed-case base files work without expansions, tracks or saves", t => {
  const { assets, sprites, object, config, park, file } = installation(t);
  assert.deepEqual(inspectInstallation(assets), { root: assets, errors: [], designs: 0, packs: [] });
  fs.unlinkSync(object);
  assert.match(inspectInstallation(assets).errors[0], /ObjData/);
  file("game/objdata/LONDONBS.DAT");
  file("game/objdata/1920racr.dat");
  file("game/tracks/Train.TD6");
  const save = file("profile/save/Park.SV6");
  file("profile/save/secret.txt");
  assert.deepEqual(browse(path.dirname(save), true).files, [save]);
  const checked = checkFolder(config, assets);
  assert.deepEqual(checked.parks.map(p => p.path), [park, save]);
  assert.deepEqual(checked.packs, ["Wacky Worlds", "Time Twister"]);
  assert.equal(checked.designs, 1);
  fs.truncateSync(sprites, 16);
  assert.match(inspectInstallation(assets).errors[0], /g1.dat/);
});

test("finds OpenRCT2 settings, additional Steam libraries, Proton and GOG", t => {
  const { root, file, assets } = installation(t);
  const library = path.join(root, "other library");
  file(".config/OpenRCT2/config.ini", 'game_path = "' + assets + '"');
  file(".local/share/Steam/steamapps/libraryfolders.vdf", '"path" "' + library + '"');
  file("other library/steamapps/appmanifest_285330.acf", '"installdir" "Custom"');
  const steam = file("other library/steamapps/common/Custom/example");
  const proton = file("other library/steamapps/compatdata/285330/pfx/drive_c/Program Files/Atari/RollerCoaster Tycoon 2/example");
  const gog = file(".wine/drive_c/GOG Games/RollerCoaster Tycoon 2 Triple Thrill Pack/example");
  const hints = installationHints(root, {}, "linux");
  assert.equal(hints.get(assets), "OpenRCT2");
  assert.equal(hints.get(path.dirname(steam)), "Steam");
  assert.equal(hints.get(path.dirname(proton)), "Wine / Proton");
  assert.equal(hints.get(path.dirname(gog)), "GOG");
});

test("saved choices relocate, ignore damaged settings and exclude credentials", t => {
  const { root, profile, choice, config, file } = installation(t);
  const endpoint = "wss://example.org/sdk";
  assert.throws(() => sdkAddress("gary", endpoint));
  assert.equal(sdkAddress("gary", "ws://localhost:8000"), "ws://localhost:8000/");
  for (const url of ["http://host", "ws://user:pass@host", "wss://host/?key=a", "ws://host/#key"]) {
    assert.throws(() => sdkAddress("custom", url));
  }
  assert.throws(() => validateChoice(config, { ...choice, player: "unknown" }));
  assert.throws(() => validateChoice(config, { ...choice, park: file("bad.txt") }));
  saveLaunch(root, profile, { ...choice, player: "custom", sdk: endpoint });
  const moved = path.join(root, "moved");
  const loaded = loadLaunch(moved, profile);
  assert.equal(loaded?.assets, path.join(moved, "game"));
  assert.equal(loaded?.park, path.join(moved, path.relative(root, choice.park)));
  assert.equal(loaded?.sdk, endpoint);
  file("profile/launcher.json", "{");
  assert.equal(loadLaunch(root, profile), undefined);
});

test("setup isolates browsing, rechecks files at start and launches only once", async t => {
  const { root, profile, config, choice, park } = installation(t);
  let calls = 0;
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const server = await startSetup(config, async selected => {
    calls++;
    assert.deepEqual(selected, choice);
    ready();
    await pending;
    return "http://127.0.0.1:4185/";
  });
  t.after(() => { release(); server.close(); });
  const { origin } = new URL(server.url);
  const post = (body: object, source = origin) => fetch(server.url, {
    method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await fetch(origin)).status, 404);
  assert.match(await (await fetch(server.url)).text(), /Park setup/);
  assert.equal((await post({ action: "browse" }, "https://example.org")).status, 403);
  assert.equal((await post([])).status, 400);
  const start = { action: "start", ...choice };
  fs.unlinkSync(park);
  assert.equal((await post(start)).status, 400);
  assert.equal(loadLaunch(root, profile), undefined);
  fs.writeFileSync(park, "restored");
  const first = post(start);
  await Promise.race([started, first.then(() => assert.fail("unexpected early response"))]);
  assert.equal((await post(start)).status, 400);
  release();
  assert.equal((await first).status, 200);
  assert.deepEqual(loadLaunch(root, profile), choice);
  assert.equal(calls, 1);
});
