import assert from "node:assert/strict";
import { RideType, worldToTile } from "@neuro-coaster/protocol";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { formatDollars } from "../packages/orchestrator/src/director/currency.ts";
import { freshGrid, released, requireNative } from "../tests/helpers/motor-checks.ts";
import { payloadOf } from "../packages/orchestrator/src/director/live/proposals.ts";

for (const [name, scenario, type] of [
  ["maze", "Crazy Castle", RideType.MAZE],
  ["golf", "Ghost Town", RideType.MINI_GOLF],
  ["dock", "Alpine Adventures", RideType.BOAT_HIRE],
  ["td6", "Crazy Castle", null],
] as const) {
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
          ? list.find((l) => l.td6Name === "Jungle Racers")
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
      assert.ok(ride?.status === "open" && ride.stations[0]?.hasEntrance && ride.stations[0].hasExit);
      const entries = (await motor.actionsSince(mark)).filter((e) => e.ok);
      const design = entries.findIndex((e) => e.action === "trackdesign");
      assert.equal(design >= 0, type === null);
      // A TD6 receipt already charges its nested track and hut actions.
      const cost = entries.slice(Math.max(0, design)).reduce((sum, e) => sum + e.cost, 0);
      assert.ok(cost > 0 && result.message.includes("for " + formatDollars(cost) + " "), String(cost));
      const track = steps.filter((s) => s.kind === "track");
      const first = track[0]!.call;
      const receipt = type === null ? entries[design] : entries.find((e) => e.action === first.action);
      assert.ok(receipt);
      for (const key of ["x", "y", "z", "direction"]) assert.equal(receipt.args[key], first.args[key], key);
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
    },
  ).catch((e) => {
    console.error(name, e);
    process.exitCode = 1;
  });
}
