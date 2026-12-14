import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { runtimeLayout } from "../packages/orchestrator/src/runtime-layout.ts";

test("portable binaries and data resolve relative to the extracted folder", () => {
  const root = path.resolve("Game Files", "Neuro Coaster");
  const linux = runtimeLayout(root, true, "linux");
  const windows = runtimeLayout(root, true, "win32");
  assert.equal(linux.gui, path.join(root, "game", "openrct2"));
  assert.equal(linux.cli, path.join(root, "game", "openrct2-cli"));
  assert.equal(windows.gui, path.join(root, "game", "openrct2.exe"));
  assert.equal(windows.cli, path.join(root, "game", "openrct2.com"));
  for (const layout of [linux, windows]) {
    assert.equal(layout.plugin, "app/neuro-coaster.js");
    assert.equal(layout.profile, "profile");
    assert.equal(layout.assets, "rct2");
    assert.equal(layout.data, "game/data");
  }
});

test("building a portable archive cannot change the checkout layout", () => {
  const dev = runtimeLayout(".", false, "linux");
  assert.equal(dev.gui, path.join("vendor", "openrct2-build", "openrct2"));
  assert.equal(dev.plugin, "dist/plugin/neuro-coaster.js");
  assert.equal(dev.assets, "vendor/rct2");
  assert.equal(dev.profile, "run/openrct2-user");
});
