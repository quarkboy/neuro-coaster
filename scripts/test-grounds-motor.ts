import assert from "node:assert/strict";
import { tileToWorld, OBJECT_ENTRY_INDEX_NULL, MapSelectType, TILE_SIZE, LAND_STEP_Z } from "@neuro-coaster/protocol";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { freshGrid, released, requireNative } from "../tests/helpers/motor-checks.ts";
import { prepareTunnelSite } from "../tests/helpers/tunnel-site.ts";
import { planFurnishArea } from "../packages/orchestrator/src/solver/upkeep.ts";
import type { BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";

await withMotorSession(
  { agentId: "grounds", agentName: "Grounds", ipcPort: 21723, hostPort: 11723, userDir: "run/test-grounds" },
  async (session) => {
    const { client, engine, stage, motor } = session;
    const { x, y, z } = await prepareTunnelSite(client);
    requireNative(session);
    async function perform(step: BuildStep) {
      const { call } = step;
      const [quote] = (await client.queryBatch([call])).results;
      assert.ok(quote?.ok, JSON.stringify(quote));
      const mark = await motor.actionMark();
      const result = await stage.performAreaSteps([step], true);
      await released(session);
      const actions = (await motor.actionsSince(mark)).filter((e) => e.action === call.action);
      console.log(call.action, quote.cost);
      assert.equal(result.completedCount, 1);
      assert.ok(actions.length > 0);
      // The paint tool can repeat while held. Only the first hit may charge.
      if (step.kind !== "paint") assert.equal(actions.length, 1);
      for (const [i, entry] of actions.entries()) {
        assert.ok(entry.ok);
        for (const [key, value] of Object.entries(call.args))
          assert.equal(entry.args[key], value, key + " " + JSON.stringify(entry));
        assert.equal(entry.cost, i === 0 ? quote.cost : 0);
      }
      assert.equal(result.results[0]?.cost, quote.cost);
      return freshGrid(session);
    }
    const tile = { x: x + 1, y: y + 2 };
    const a = tileToWorld(tile.x),
      b = tileToWorld(tile.y);
    for (const action of ["landraise", "landlower", "waterraise", "waterlower"]) {
      const water = action.startsWith("water");
      const args = {
        x1: a,
        y1: b,
        x2: a,
        y2: b,
        ...(water ? {} : { x: a + TILE_SIZE / 2, y: b + TILE_SIZE / 2, selectionType: MapSelectType.FULL }),
      };
      const grid = await perform({
        kind: water ? "water" : "terrain",
        tile,
        z: action === "landlower" || action === "waterlower" ? z + LAND_STEP_Z : z,
        usesRide: false,
        call: { action, args },
      });
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++) {
          const t = grid.get(tile.x + i, tile.y + j)!;
          assert.equal(t.surfaceZ, z + (!i && !j && action === "landraise" ? LAND_STEP_Z : 0));
          assert.equal(t.waterHeight, !i && !j && action === "waterraise" ? z + LAND_STEP_Z : 0);
        }
    }
    const sand = (await client.getObjects("terrain_surface")).objects.find((o) => o.identifier.endsWith(".sand"));
    assert.ok(sand);
    const paint = {
      action: "surfacesetstyle",
      args: {
        x1: a,
        y1: b,
        x2: a,
        y2: b,
        surfaceStyle: sand.index,
        edgeStyle: OBJECT_ENTRY_INDEX_NULL,
        surfaceColour1: 0,
        edgeColour1: 0,
      },
    };
    await perform({ kind: "paint", tile, z, usesRide: false, call: paint });
    // The same surface should now cost nothing on this tile, but still cost money next door.
    const neighbor = { ...paint, args: { ...paint.args, x1: a + TILE_SIZE, x2: a + TILE_SIZE } };
    const [again, next] = (await client.queryBatch([paint, neighbor])).results;
    assert.ok(again?.ok && again.cost === 0 && next?.ok && next.cost > 0);
    const view = await engine.refreshWorld();
    const objects = await client.getObjects("footpath_addition");
    const plan = planFurnishArea(await freshGrid(session), objects.objects, view, {
      targetType: "whole_park",
      item: "benches",
    });
    const [step] = plan.steps;
    assert.ok(step?.tile);
    const { x: px, y: py } = step.tile;
    const placed = await perform(step);
    assert.equal(placed.get(px, py)?.pathAdditionIndex, step.call.args.object);
    const { x: wx, y: wy, z: wz } = step.call.args;
    // A bench on a path is a protected mixed tile. Never send a refused height edit.
    const protectedTile = {
      action: "landraise",
      args: { x: wx, y: wy, x1: wx, y1: wy, x2: wx, y2: wy, selectionType: MapSelectType.FULL },
    };
    const [blocked] = (await client.queryBatch([protectedTile])).results;
    assert.ok(blocked && !blocked.ok);
    const removed = await perform({
      ...step,
      call: { action: "footpathadditionremove", args: { x: wx, y: wy, z: wz } },
    });
    const path = removed.get(px, py);
    assert.ok(path?.hasPath && !path.pathHasAddition);
    assert.equal(path.pathAdditionIndex, undefined);
    assert.equal(path.pathEdges, placed.get(px, py)?.pathEdges);
  },
);
