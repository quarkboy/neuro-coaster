import assert from "node:assert/strict";
import test from "node:test";
import { encodeMapTiles, type EngineActionCall } from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { MotorEngine } from "../packages/orchestrator/src/motor/engine.ts";
import { Choreographer } from "../packages/orchestrator/src/motor/choreographer.ts";
import { WorldSight } from "../packages/orchestrator/src/motor/world-sight.ts";
import { ConstructionView } from "../packages/orchestrator/src/motor/construction-view.ts";
import { FakeGame } from "./helpers/fake-game.ts";
import { makeGrid } from "./helpers/offline-world.ts";

async function setup(underground: boolean) {
  const game = new FakeGame();
  game.seeThrough = { underground, supports: true };
  const engine = new MotorEngine({ client: game, getSpeed: () => 40, rng: () => 0.5 });
  await engine.init();
  await engine.capture(true);
  const sight = new WorldSight(engine, new Choreographer(engine));
  const tile = makeGrid(1, 1, 112).get(0, 0)!;
  tile.waterHeight = 144;
  const client = {
    getMapTiles: async () =>
      encodeMapTiles({ mapWidth: 1, mapHeight: 1, x0: 0, y0: 0, width: 1, height: 1 }, [tile]),
  } as unknown as IpcClient;
  const view = new ConstructionView(engine, sight, client);
  await view.begin();
  return { game, engine, sight, view };
}

function piece(z: number, action = "trackplace"): EngineActionCall {
  return { action, args: { x: 0, y: 0, z } };
}

test("construction switches at portals, respects land under water, and restores the original view", async () => {
  const { game, engine, sight, view } = await setup(false);
  await engine.run(async (signal) => {
    await view.follow(piece(64), signal);
    assert.equal(game.seeThrough.underground, true);
    const clicks = game.clicks.length;
    await view.follow(piece(64, "footpathplace"), signal);
    assert.equal(game.clicks.length, clicks);
    await view.follow(piece(160), signal);
    assert.equal(game.seeThrough.underground, false);
    await view.follow(piece(64, "trackremove"), signal);
    assert.equal(game.seeThrough.underground, true);
    assert.ok(!sight.hasActiveSeeThrough);
  });
  await view.restore();
  assert.deepEqual(game.seeThrough, { underground: false, supports: true });
  engine.dispose();
});

test("a cancelled build restores an already underground viewport after losing pointer capture", async () => {
  const { game, engine, view } = await setup(true);
  const ac = new AbortController();
  await assert.rejects(
    engine.run(async (signal) => {
      await view.follow(piece(160), signal);
      assert.equal(game.seeThrough.underground, false);
      await engine.capture(false);
      ac.abort();
      await view.ensure(signal);
    }, ac.signal),
    { name: "AbortError" },
  );
  await view.restore();
  await view.restore();
  assert.deepEqual(game.seeThrough, { underground: true, supports: true });
  assert.equal(engine.captured, false);
  engine.dispose();
});
