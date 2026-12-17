import { TILE_SIZE, tileToWorld, TrackElemType as E } from "@neuro-coaster/protocol";
import { prepareTunnelSite } from "../tests/helpers/tunnel-site.ts";
import { pathSteps, trackPlaceStep, trackRemoveStep } from "../packages/orchestrator/src/solver/track-steps.ts";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import assert from "node:assert/strict";
import { recordDirectActions, withMotorSession } from "../tests/helpers/motor-session.ts";

await withMotorSession(
  {
    agentId: "tunnel-test",
    agentName: "Tunnel Test",
    ipcPort: 21663,
    hostPort: 11663,
    userDir: "run/test-tunnel-motor",
  },
  async ({ client, motor, stage }) => {
    const { x, y, z, read, apply } = await prepareTunnelSite(client);
    const style = await resolveFootpathStyle(client);
    const obj = (await client.getResearch()).inventedRides.find((r) => r.category === "rollercoaster")!;
    const created = await client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: obj.rideType,
          rideObject: obj.objectIndex,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);
    const ride = Number(created.results[0]!.data?.ride);
    const pieces = [E.BEGIN_STATION, E.MIDDLE_STATION, E.END_STATION, E.FLAT, E.FLAT, E.FLAT].map((type, i) => ({
      x: tileToWorld(x + i),
      y: tileToWorld(y + 4),
      z,
      direction: 2,
      type,
    }));
    const track = pieces.map((p) => trackPlaceStep(p, obj.rideType, ride));
    await apply(track.slice(0, 3).map((s) => s.call));
    const pathRun = (j: number, isQueue: boolean) =>
      pathSteps(
        [0, 1, 2, 3, 4, 5].map((i) => ({
          x: x + i,
          y: y + j,
          baseZ: z,
          exitZ: z,
          slopeType: 0 as const,
          slopeDirection: 0,
          isQueue,
        })),
        style,
      );
    const fallback = recordDirectActions(client);
    const seen = new Set<boolean>();
    const state = motor.uiState.bind(motor);
    motor.uiState = async () => {
      const ui = await state();
      if (ui) seen.add(!!ui.seeThrough.underground);
      return ui;
    };
    const undo = pieces
      .slice(3)
      .reverse()
      // Demolish is only clicked when the window shows the head beyond the piece.
      .map((p) => ({
        ...trackRemoveStep(p),
        undoHead: { x: p.x + TILE_SIZE, y: p.y, z: p.z, direction: p.direction, rideId: ride },
      }));
    for (const steps of [track.slice(3), undo, track.slice(3), [...pathRun(0, false), ...pathRun(2, true)]]) {
      const original = steps[0]!.kind === "path";
      if (original) {
        await stage.settle();
        await motor.resetConstructionView(true);
        assert.equal((await state())?.seeThrough.underground, true);
      }
      seen.clear();
      const result = await stage.performAreaSteps(steps, true);
      console.log(steps[0]!.kind, result.completedCount, seen, fallback);
      assert.equal(result.completedCount, steps.length);
      assert.ok(seen.has(true));
      assert.ok(seen.has(false));

      await new Promise((r) => setTimeout(r, 400));
      assert.equal((await state())?.seeThrough.underground, original);
    }
    const final = await read();
    for (const j of [0, 2, 4]) {
      const t = final.get(x + 3, y + j)!;
      assert.ok(t.spans?.some((s) => s.baseZ === z && s.kind === (j === 4 ? "track" : "path")));
      if (j !== 4) {
        assert.equal(t.pathIsQueue, j === 2);
        assert.equal(t.pathEdges, 5);
      }
    }
    await stage.settle();
    assert.deepEqual(fallback, []);
  },
);
