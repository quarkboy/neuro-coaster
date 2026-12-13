import assert from "node:assert/strict";
import test from "node:test";
import { ActionQueue } from "../packages/orchestrator/src/director/action-queue.ts";
import { DirectorMenus } from "../packages/orchestrator/src/director/menus.ts";
import { SettingsStore } from "../packages/orchestrator/src/settings.ts";
import { StubDirectorEngine } from "./helpers/stub-engine.ts";

test("a failed writer releases the next writer without delaying acknowledgements or reports", async () => {
  const queue = new ActionQueue();
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = queue.accept(async () => {
    events.push("ack 1");
    return { done: queue.enqueue(async () => {
      events.push("start");
      await gate;
      throw new Error("placement failed");
    }) };
  });
  const second = queue.accept(async () => {
    events.push("ack 2");
    return { done: queue.enqueue(async () => { events.push("next"); }) };
  });
  await queue.accept(async () => ({
    done: queue.immediate(async () => { events.push("report"); }),
  }));
  assert.deepEqual(events, ["ack 1", "start", "ack 2", "report"]);
  assert.equal(queue.pending, 2);
  release();
  await assert.rejects(first, /placement failed/);
  await Promise.all([second, queue.idle()]);
  assert.equal(events.at(-1), "next");
  assert.equal(queue.pending, 0);
  assert.equal(queue.reporting, 0);
});

function menuFixture() {
  const engine = new StubDirectorEngine();
  const forces: string[] = [];
  const menus = new DirectorMenus({
    engine,
    neuro: {
      forceActions: options => { forces.push(options.actionNames[0]!); },
      hasActiveForce: () => forces.length > 0,
      clearForce: () => { forces.pop(); },
      sendContext: () => {},
    },
    settings: new SettingsStore({ autoPauseOnModal: true }),
    world: () => engine.world,
    refreshWorld: async () => engine.world,
    emitActivity: () => {},
    pushFeed: () => {},
    syncHud: async () => {},
  });
  return { engine, menus, forces };
}

test("an operator cancellation during auto-pause cannot revive the dismissed menu", async () => {
  const { menus, forces, engine } = menuFixture();
  engine.world.snapshot.paused = false;
  const opening = menus.openMenu("gentle_ride", "Carousel", []);
  assert.ok(menus.getActiveMenu());
  menus.close();
  await opening;
  assert.deepEqual(forces, []);
  await menus.afterMenuClosed();
  assert.equal(engine.world.snapshot.paused, false);
});

test("closing placement consumes the choice immediately and respects pre-existing pauses even if cleanup fails", async () => {
  const { engine, menus, forces } = menuFixture();
  engine.endPlacement = async () => { throw new Error("highlight failed"); };
  for (const paused of [false, true]) {
    engine.world.snapshot.paused = paused;
    await menus.openMenu("gentle_ride", "Carousel", []);
    assert.equal(menus.getActiveMenu()?.menuId, paused ? 2 : 1);
    assert.equal(engine.world.snapshot.paused, true);
    assert.deepEqual(forces, ["choose_site"]);
    menus.close();
    assert.equal(menus.getActiveMenu(), null);
    assert.equal(menus.mode, "PARK_DIRECTOR");
    assert.deepEqual(forces, []);
    await assert.rejects(menus.afterMenuClosed(), /highlight failed/);
    assert.equal(engine.world.snapshot.paused, paused);
  }
});
