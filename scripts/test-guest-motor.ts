import assert from "node:assert/strict";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { released, requireNative, freshGrid } from "../tests/helpers/motor-checks.ts";
import { PeepPickupType, tileToWorld, worldToTile, TILE_SIZE } from "@neuro-coaster/protocol";
await withMotorSession(
  { agentId: "guest", agentName: "Guest", ipcPort: 21725, hostPort: 11725, userDir: "run/test-guest" },
  async (session) => {
    const { client, motor, engine } = session;
    const grid = await freshGrid(session);
    const view = await motor.waitFor(async () => {
      const current = await engine.refreshWorld();
      return current.guests.sampleGuests.some((g) => grid.get(worldToTile(g.x), worldToTile(g.y))?.owned)
        ? current
        : null;
    }, 10000);
    assert.ok(view, "No guest in the park");
    const planned: Record<string, unknown>[] = [];
    const perform = session.stage.performActions.bind(session.stage);
    session.stage.performActions = (calls, ...rest) => {
      for (const call of calls)
        if (call.action === "peeppickup" && call.args.type === PeepPickupType.PLACE) planned.push(call.args);
      return perform(calls, ...rest);
    };
    const guest = view.guests.sampleGuests.find((g) => grid.get(worldToTile(g.x), worldToTile(g.y))?.owned);
    assert.ok(guest);
    const reachable = grid.getReachablePathTiles();
    const zone = view.analysis.zones.find((z) =>
      reachable.some((p) => Math.abs(p.x - z.centerX) < 6 && Math.abs(p.y - z.centerY) < 6),
    );
    assert.ok(zone);
    requireNative(session);
    const mark = await motor.actionMark();
    const result = await engine.guestAction({
      guestId: guest.id,
      action: "move_to_zone",
      world: view,
      zoneId: zone.id,
    });
    await released(session);
    const entries = await motor.actionsSince(mark);
    console.log(result.message);
    assert.ok(result.ok, result.message);
    assert.equal(planned.length, 1);
    const moves = entries.filter((e) => e.action === "peeppickup" && e.args.type !== PeepPickupType.CANCEL);
    assert.deepEqual(
      moves.map((e) => e.args.type),
      [PeepPickupType.PICKUP, PeepPickupType.PLACE],
    );
    for (const e of moves) {
      assert.ok(e.ok);
      assert.equal(e.cost, 0);
      assert.equal(e.args.id, guest.id);
    }
    const { x, y, z } = planned[0]!;
    const tx = worldToTile(Number(x)),
      ty = worldToTile(Number(y));
    const drop = moves[1]!.args;
    assert.deepEqual([drop.x, drop.y, drop.z], [tileToWorld(tx), tileToWorld(ty), z]);
    assert.equal(grid.get(tx, ty)?.pathZ, z);
    const moved = (await client.getGuestsSummary()).sampleGuests.find((g) => g.id === guest.id);
    assert.ok(
      moved && Math.abs(moved.x - Number(x)) <= 1.5 * TILE_SIZE && Math.abs(moved.y - Number(y)) <= 1.5 * TILE_SIZE,
      "Guest should still be near the drop",
    );
  },
);
