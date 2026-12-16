import assert from "node:assert/strict";
import test from "node:test";
import { UiOperator } from "../packages/orchestrator/src/motor/ui-operator.ts";
import { Choreographer } from "../packages/orchestrator/src/motor/choreographer.ts";
import { manhattan, PatrolAreaMode, type MotorCursorParams } from "@neuro-coaster/protocol";
import { MotorEngine } from "../packages/orchestrator/src/motor/engine.ts";
import { dragPatrol, patrolBrushes, patrolStrokes, patrolTarget } from "../packages/orchestrator/src/motor/patrol-strokes.ts";
import { FakeGame } from "./helpers/fake-game.ts";

test("patrol rectangles turn into independent drags for setting and unsetting, including turns and gaps", () => {
  const row = (x: number, y: number, n: number) => Array.from({ length: n }, (_, i) => ({ x: x + i, y }));
  const old = row(1, 2, 4);
  const change = (x1: number, x2: number, y: number, mode: number) => ({
    action: "staffsetpatrolarea",
    args: { id: 1, x1: x1 * 32, x2: x2 * 32, y1: y * 32, y2: y * 32, mode },
  });
  const target = patrolTarget(old, [
    change(1, 3, 2, PatrolAreaMode.UNSET),
    change(4, 6, 2, PatrolAreaMode.SET),
    change(6, 6, 3, PatrolAreaMode.SET),
    change(8, 8, 3, PatrolAreaMode.SET),
  ]);
  assert.deepEqual(target, [...row(4, 2, 3), { x: 6, y: 3 }, { x: 8, y: 3 }]);
  const strokes = patrolStrokes(old, target);
  assert.deepEqual(strokes.map((g) => g.length).sort(), [1, 3, 3]);
  for (const g of strokes) {
    for (let i = 1; i < g.length; i++) assert.equal(manhattan(g[i - 1], g[i]), 1);
    assert.ok(g.every((p) => p.x < 4 === g[0].x < 4));
  }
  assert.deepEqual(patrolStrokes(target, target), []);
  assert.deepEqual(patrolStrokes(old, patrolTarget(old, [change(1, 1, 1, PatrolAreaMode.CLEAR_ALL)])), [old]);
});

test("the motor holds the button across every centre and releases before changing height", async () => {
  const game = new FakeGame();
  const engine = new MotorEngine({ client: game, getSpeed: () => 8 });
  await engine.init();
  engine.uiState = async () =>
    ({ captured: true, patrolStaffId: 7 }) as NonNullable<Awaited<ReturnType<MotorEngine["uiState"]>>>;
  engine.projectPatrol = async (points) => ({
    points: points.map((p) => ({ ...p, visible: true, z: p.x < 160 ? 112 : 128 })),
  });
  await dragPatrol(
    engine,
    7,
    [
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ],
    new AbortController().signal,
  );
  const commands = game.requests.filter((r) => r.method === "motor_cursor").map((r) => r.params as MotorCursorParams);
  assert.deepEqual(
    commands.map((c) => c.then ?? "move"),
    ["move", "press", "move", "release", "move", "press", "move", "release"],
  );
  assert.deepEqual(
    commands[2].path.map((p) => p.x),
    [112, 144],
  );
  assert.deepEqual(
    game.requests.filter((r) => r.method === "motor_placement").map((r) => (r.params as { z: number }).z),
    [112, 128],
  );
});

test("a cancelled drag lifts the mouse without moving to another tile", async () => {
  const game = new FakeGame();
  const engine = new MotorEngine({ client: game, getSpeed: () => 8 });
  await engine.init();
  const abort = new AbortController();
  const action = engine.cursorAction.bind(engine);
  engine.cursorAction = async (...args) => {
    await action(...args);
    abort.abort();
  };
  await assert.rejects(
    engine.dragThrough(
      [
        { x: 100, y: 200 },
        { x: 132, y: 216 },
      ],
      abort.signal,
    ),
  );
  const last = game.requests.at(-1)!;
  assert.equal(last.method, "motor_cursor");
  assert.equal((last.params as MotorCursorParams).then, "release");
  assert.deepEqual((last.params as MotorCursorParams).path, []);
});

test("square brushes cover mixed add/erase masks without touching holes or toggling twice", () => {
  const rectangle = (x: number, y: number, w: number, h: number) =>
    Array.from({ length: w*h }, (_, i) => ({ x: x + i%w, y: y + Math.floor(i/w) }));
  const shared = { x: 8, y: 14 };
  const old = [...rectangle(20, 10, 3, 9), shared];
  const wanted = [...rectangle(2, 10, 12, 4), ...rectangle(2, 14, 4, 1), shared];
  const plan = patrolBrushes(old, wanted);
  assert.deepEqual(plan.map(p => [p.size, p.stroke.length]), [[4,3], [3,3], [1,4]]);
  const mask = new Set(old.map(p => JSON.stringify(p)));
  for (const { size, stroke } of plan) {
    const remove = mask.has(JSON.stringify(stroke[0]));
    for (const p of stroke) {
      const d = Math.floor(size/2);
      for (const tile of rectangle(p.x-d, p.y-d, size, size)) {
        const id = JSON.stringify(tile);
        assert.equal(mask.has(id), remove);
        assert.notEqual(id, JSON.stringify(shared));
        if (remove) mask.delete(id);
        else mask.add(id);
      }
    }
  }
  assert.deepEqual(mask, new Set(wanted.map(p => JSON.stringify(p))));
  assert.deepEqual(patrolBrushes(wanted, wanted), []);
  assert.ok(patrolBrushes(old, wanted, 1).every(p => p.size === 1));
});

test("a delayed brush change is confirmed without an extra click", async () => {
  const engine = new MotorEngine({ client: new FakeGame(), getSpeed: () => 8 });
  const choreographer = new Choreographer(engine);
  const op = new UiOperator(engine, choreographer);
  let clicks = 0;
  let reads = 0;
  op.clickable = async () => true;
  choreographer.hoverWidget = async () => true;
  engine.cursorAction = async () => { clicks++; };
  engine.uiState = async () =>
    ({ captured: true, patrolStaffId: 7, land: { size: ++reads <= 2 ? 3 : 2 } }) as NonNullable<Awaited<ReturnType<MotorEngine["uiState"]>>>;
  assert.equal(await op.setToolSize("patrol_area", 2, new AbortController().signal), true);
  assert.equal(clicks, 1);
  assert.equal(reads, 3);
});
