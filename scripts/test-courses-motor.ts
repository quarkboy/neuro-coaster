import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { RideMode, RideSetSetting, RideType, worldToTile } from "@neuro-coaster/protocol";
import { withMotorSession, type MotorTestSession } from "../tests/helpers/motor-session.ts";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { formatDollars } from "../packages/orchestrator/src/director/currency.ts";
import { freshGrid, released, requireNative } from "../tests/helpers/motor-checks.ts";
import { parseTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { payloadOf } from "../packages/orchestrator/src/director/live/proposals.ts";

/**
 * Saves a built ride with changed settings and builds the save again. The game
 * was not restarted, so its list must have picked the file up, and it applies
 * the settings itself: nothing may be clicked or sent for them afterwards.
 */
async function rebuildFromSave(session: MotorTestSession, rideId: number): Promise<void> {
  const { client, engine, motor, savedTracksDir } = session;
  const { DEPARTURE, MIN_WAITING_TIME, MAX_WAITING_TIME } = RideSetSetting;
  // `requireNative` guards this session's client; preparing the save is not part of the check.
  const changed = await IpcClient.prototype.executeBatch.call(client, [[DEPARTURE, 67], [MIN_WAITING_TIME, 17], [MAX_WAITING_TIME, 44]].map(
    ([setting, value]) => ({ action: "ridesetsetting", args: { ride: rideId, setting, value } })));
  assert.ok(changed.results.every((r) => r.ok));
  fs.rmSync(savedTracksDir, { recursive: true, force: true });
  fs.mkdirSync(savedTracksDir, { recursive: true });
  const saved = path.join(savedTracksDir, "Saved Again.td6");
  assert.ok((await client.coasterExportTd6({ rideId, filePath: saved })).ok);

  const view = await engine.refreshWorld();
  const item = (await engine.listBuildCatalog("prebuilt_coaster", view)).find((l) => l.td6Name === "Saved Again");
  assert.match(item?.label ?? "", /player-saved design/);
  const menu = await engine.proposeSites("prebuilt_coaster", item!, view);
  await engine.endPlacement();
  assert.ok(menu.proposals[0], menu.feedback);
  const mark = await motor.actionMark();
  const result = await engine.commitSite({ ...menu, menuId: 2, category: "prebuilt_coaster" }, menu.proposals[0], {});
  await released(session);
  assert.ok(result.ok && result.rideId !== undefined, result.message);
  const entries = (await motor.actionsSince(mark)).filter((e) => e.ok);
  const placed = entries.findIndex((e) => e.action === "trackdesign");
  assert.ok(placed >= 0, "the cursor found the saved design in the game's list");
  const isSetting = (action: string) => action === "ridesetsetting" || action === "ridesetvehicle";
  assert.deepEqual(entries.slice(placed + 1).filter((e) => isSetting(e.action)), []);

  const copy = path.join(savedTracksDir, "..", "copy.td6");
  assert.ok((await client.coasterExportTd6({ rideId: result.rideId, filePath: copy })).ok);
  const [a, b] = [saved, copy].map((file) => parseTd6(fs.readFileSync(file), "ride"));
  for (const key of ["rideMode", "numberOfTrains", "numberOfCarsPerTrain", "departFlags", "minWaitingTime",
    "maxWaitingTime", "operationSetting", "liftHillSpeed", "numCircuits"] as const) assert.equal(b![key], a![key], key);
  assert.equal(b!.minWaitingTime, 17);
  console.log("saved design rebuilt:", result.message);
}

for (const [name, scenario, type] of [
  ["maze", "Crazy Castle", RideType.MAZE],
  ["golf", "Ghost Town", RideType.MINI_GOLF],
  ["dock", "Alpine Adventures", RideType.BOAT_HIRE],
  ["td6", "Crazy Castle", null],
  ["shuttle", "Infernal Views", null],
  ["mouse", "Build your own Six Flags Park", null],
] as const) {
  if (process.argv.includes("--designs-only") && type !== null) continue;
  await withMotorSession(
    {
      agentId: name,
      agentName: name,
      ipcPort: 21722,
      hostPort: 11722,
      userDir: "run/test-" + name,
      scenario: scenario + ".SC6",
    },
    async (session) => {
      const { client, engine, motor } = session;
      const category = type === null ? "prebuilt_coaster" : "custom_ride";
      const view = await engine.refreshWorld();
      const list = await engine.listBuildCatalog(category, view);

      const item =
        type === null
          ? list.find((l) => l.td6Name === (name === "mouse" ? "Mutant Mouse" : name === "shuttle" ? "Cobra" : "Cheesy Mice"))
          : list.find((l) => l.rideItem?.rideType === type && l.layoutName);
      assert.ok(item);
      const menu = await engine.proposeSites(category, item, view);
      await engine.endPlacement();
      const site = menu.proposals[0];
      assert.ok(site, menu.feedback);
      const payload = payloadOf(site);
      assert.ok(payload.kind === "build_plan");
      const { steps } = payload.plan;
      requireNative(session);
      const mark = await motor.actionMark();
      const result = await engine.commitSite({ ...menu, menuId: 1, category }, site, {});
      await released(session);
      console.log(name, result.message);
      assert.ok(result.ok && result.rideId !== undefined, result.message);
      const ride = (await client.getRides()).find((r) => r.id === result.rideId);
      assert.ok(ride?.status === "open");
      if (name === "mouse") {
        assert.ok(ride.stations[0]?.exit && ride.stations[1]?.entrance);
        assert.equal(ride.stations[1].z - ride.stations[0].z, 32);
        assert.equal(ride.operation?.objectIndex, item.rideItem?.objectIndex);
      } else assert.ok(ride.stations[0]?.hasEntrance && ride.stations[0].hasExit);
      const entries = (await motor.actionsSince(mark)).filter((e) => e.ok);
      if (view.snapshot.rules?.ridePrices === false) assert.ok(!entries.some(e => e.action === "ridesetprice"));
      const design = entries.findIndex((e) => e.action === "trackdesign");
      assert.equal(design >= 0, type === null);
      // A TD6 receipt already charges its nested track and hut actions.
      const cost = entries.slice(Math.max(0, design)).reduce((sum, e) => sum + e.cost, 0);
      assert.ok(cost > 0 && result.message.includes("for " + formatDollars(cost) + " "), String(cost));
      const track = steps.filter((s) => s.kind === "track");
      const first = track[0]!.call;
      const receipt = type === null ? entries[design] : entries.find((e) => e.action === first.action);
      assert.ok(receipt);
      for (const key of ["x", "y", "direction"]) assert.equal(receipt.args[key], first.args[key], key);
      assert.equal(receipt.args.z, type === null ? payload.plan.baseZ : first.args.z);
      if (name === "shuttle") {
        assert.notEqual(receipt.args.z, first.args.z);
        assert.equal(ride.operation?.mode, RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE);
      }
      if (type !== null) {
        const pieces = entries.filter((e) => e.action === first.action);
        assert.equal(pieces.length, track.length);
        for (const [i, piece] of pieces.entries()) {
          assert.equal(piece.args.ride, result.rideId);
          const args = track[i]!.call.args;
          const keys: string[] = type === RideType.MAZE ? ["mode", "x", "y", "z"] : ["x", "y", "z", "direction"];
          for (const key of keys) assert.equal(piece.args[key], args[key], key + " at " + i);
        }
      }
      const grid = await freshGrid(session);
      const station = grid.get(worldToTile(Number(first.args.x)), worldToTile(Number(first.args.y)));
      assert.ok(station?.spans?.some((s) => s.kind === "track" && s.baseZ === first.args.z));
      const paths = steps.filter((s) => s.kind === "queue" || s.kind === "path");
      assert.ok(paths.some((s) => s.kind === "queue") && paths.some((s) => s.kind === "path"));
      for (const step of paths) {
        const { x, y, z } = step.call.args;
        const tile = grid.get(worldToTile(Number(x)), worldToTile(Number(y)));
        assert.ok(
          tile?.hasPath &&
            [tile, ...(tile.upperPaths ?? [])].some(
              (layer) => layer.pathZ === z && layer.pathIsQueue === (step.kind === "queue"),
            ),
          JSON.stringify(step),
        );
      }
      assert.equal(await motor.inspectWindow("footpath"), null);
      if (name === "td6") await rebuildFromSave(session, result.rideId);
    },
  ).catch((e) => {
    console.error(name, e);
    process.exitCode = 1;
  });
}
