import assert from "node:assert/strict";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  type CameraFocusParams,
  type IpcEvent,
  type IpcMethod,
  type IpcParams,
  type IpcResult,
  type MotorCursorParams,
  type MotorDonePayload,
  type MotorWindowInfo,
  type ScreenXY,
  type TileXY,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { Choreographer } from "../packages/orchestrator/src/motor/choreographer.ts";
import { MotorEngine, type MotorLink } from "../packages/orchestrator/src/motor/engine.ts";
import { MotorStage } from "../packages/orchestrator/src/motor/motor-stage.ts";
import {
  distance,
  fittsDurationMs,
  hoverDwellMs,
  minimumJerk,
  OVERSHOOT_MIN_DISTANCE,
  pathDurationMs,
  planCursorPath,
  quadraticBezier,
  scaleMs,
} from "../packages/orchestrator/src/motor/trajectories.ts";
import { parseMotorSpeed, SettingsStore } from "../packages/orchestrator/src/session/settings.ts";
import type { BuildStep } from "../packages/orchestrator/src/solver/build-plan.ts";

/** Returns the given values in turn, then repeats the last one. */
function sequence(...values: number[]): () => number {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

/**
 * Stands in for the plugin's motor: accepts animations, reports each one done
 * after its (shortened) duration, and records everything it was asked.
 */
class FakeMotorPlugin implements MotorLink {
  available = true;
  /** Real milliseconds an animation takes per requested millisecond. */
  timeScale = 0.02;
  screen = { width: 1000, height: 600 };
  cursor: ScreenXY = { x: 100, y: 100 };
  /** World point -> screen point; replaced by tests that pan. */
  project: (p: WorldXYZ) => ScreenXY & { visible: boolean } = (p) => ({ x: p.x, y: p.y, visible: true });
  windows = new Map<string, MotorWindowInfo>();

  readonly requests: Array<{ method: IpcMethod; params: unknown }> = [];
  readonly highlights: TileXY[][] = [];
  readonly focuses: CameraFocusParams[] = [];
  private readonly listeners = new Set<(evt: IpcEvent) => void>();
  private readonly running = new Map<number, { timer: NodeJS.Timeout; end?: ScreenXY }>();

  onEvent(listener: (evt: IpcEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  methods(): IpcMethod[] {
    return this.requests.map((r) => r.method);
  }

  cursorRequests(): MotorCursorParams[] {
    return this.requests.filter((r) => r.method === "motor_cursor").map((r) => r.params as MotorCursorParams);
  }

  private emitDone(payload: MotorDonePayload): void {
    for (const listener of this.listeners) {
      listener({ v: PROTOCOL_VERSION, type: "evt", event: "motor_done", payload });
    }
  }

  private start(id: number, durationMs: number, end?: ScreenXY): void {
    const timer = setTimeout(() => {
      this.running.delete(id);
      if (end) this.cursor = end;
      this.emitDone({ id, cancelled: false, ...(end ? { cursor: end } : {}) });
    }, durationMs * this.timeScale);
    this.running.set(id, { timer, ...(end ? { end } : {}) });
  }

  async request<M extends IpcMethod>(method: M, params: IpcParams<M>): Promise<IpcResult<M>> {
    this.requests.push({ method, params });
    return this.answer(method, params) as IpcResult<M>;
  }

  private answer(method: IpcMethod, params: unknown): unknown {
    const none = { accepted: false, reason: "unpatched" };
    switch (method) {
      case "motor_capabilities":
        return this.available
          ? { available: true, version: 1, screen: this.screen, cursor: { ...this.cursor, visible: false } }
          : { available: false, reason: "unpatched" };
      case "motor_cursor": {
        if (!this.available) return none;
        const p = params as MotorCursorParams;
        const last = p.path.at(-1);
        this.start(p.id, p.path.reduce((sum, s) => sum + s.durationMs, 0), last ? { x: last.x, y: last.y } : this.cursor);
        return { accepted: true };
      }
      case "motor_pan": {
        if (!this.available) return none;
        const p = params as IpcParams<"motor_pan">;
        this.start(p.id, p.durationMs);
        return { accepted: true };
      }
      case "motor_cancel": {
        const cancelled = [...this.running.keys()];
        for (const [id, entry] of this.running) {
          clearTimeout(entry.timer);
          this.emitDone({ id, cancelled: true });
        }
        this.running.clear();
        return { cancelled, cursor: this.cursor };
      }
      case "motor_world_to_screen": {
        const p = params as IpcParams<"motor_world_to_screen">;
        return this.available ? { points: p.points.map((pt) => this.project(pt)), screen: this.screen } : { points: [] };
      }
      case "motor_inspect_window":
      case "motor_open_window": {
        const p = params as { kind: string };
        return { window: this.windows.get(p.kind) ?? null };
      }
      case "motor_click_widget": {
        const p = params as IpcParams<"motor_click_widget">;
        if (p.activate && p.key === "close") this.windows.delete(p.kind);
        return { clicked: true };
      }
      case "motor_close_window": {
        const p = params as { kind: string };
        return { closed: this.windows.delete(p.kind) };
      }
      case "motor_idle":
        return { accepted: this.available };
      default:
        throw new Error(`FakeMotorPlugin: unexpected ${method}`);
    }
  }

  /** The two non-motor calls a stage makes, so this can pose as an `IpcClient`. */
  asClient(): IpcClient {
    return {
      request: this.request.bind(this),
      onEvent: this.onEvent.bind(this),
      setHighlight: async (tiles: TileXY[]) => {
        this.highlights.push(tiles);
        return { applied: true };
      },
      focusCamera: async (params: CameraFocusParams) => {
        this.focuses.push(params);
        return { applied: true };
      },
    } as unknown as IpcClient;
  }
}

async function makeEngine(plugin: FakeMotorPlugin, speed: () => number = () => 1, rng = sequence(0.9, 0.5)): Promise<MotorEngine> {
  const engine = new MotorEngine({ client: plugin, getSpeed: speed, rng });
  await engine.init();
  return engine;
}

test("cursor kinematics: Fitts durations, minimum-jerk easing and Bezier arcs", () => {
  // Bounded at both ends, and never shorter for a farther or smaller target.
  assert.equal(fittsDurationMs(0, 24), 140);
  assert.equal(fittsDurationMs(1e12, 1), 440);
  assert.ok(fittsDurationMs(800, 24) > fittsDurationMs(200, 24));
  assert.ok(fittsDurationMs(400, 8) > fittsDurationMs(400, 64));
  assert.ok(Math.abs(fittsDurationMs(600, 24) - (130 + 18 * Math.log2(26))) < 1e-9);

  // Starts and ends at rest, symmetric about the midpoint, clamped outside [0, 1].
  assert.equal(minimumJerk(0), 0);
  assert.equal(minimumJerk(1), 1);
  assert.equal(minimumJerk(0.5), 0.5);
  assert.ok(Math.abs(minimumJerk(0.25) + minimumJerk(0.75) - 1) < 1e-12);
  assert.ok(minimumJerk(0.01) < 0.0001, "no initial jump");
  assert.equal(minimumJerk(-3), 0);
  assert.equal(minimumJerk(3), 1);

  assert.deepEqual(quadraticBezier({ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }, 0.5), { x: 50, y: 50 });

  // One arc: bowed to one side by 4-12% of the distance, perpendicular to travel.
  const from = { x: 0, y: 0 };
  const to = { x: 200, y: 0 };
  for (const [sideRoll, bowRoll, expectedBow] of [
    [0.9, 0, 0.04 * 200],
    [0.9, 1, 0.12 * 200],
    [0.1, 0.5, -0.08 * 200],
  ] as const) {
    const path = planCursorPath(from, to, { speed: 1, rng: sequence(sideRoll, bowRoll) });
    assert.equal(path.length, 1);
    assert.equal(path[0].x, 200);
    assert.equal(path[0].controlX, 100);
    assert.ok(Math.abs((path[0].controlY ?? 0) - expectedBow) < 1e-9);
    assert.equal(path[0].easing, "minimum_jerk");
    assert.equal(path[0].durationMs, fittsDurationMs(200, 24));
  }

  // Long jumps sometimes overshoot along the line of travel and settle back.
  const far = { x: OVERSHOOT_MIN_DISTANCE + 100, y: 0 };
  const overshoot = planCursorPath(from, far, { speed: 1, rng: sequence(0.9, 0.5, 0.1, 0.5, 0.5) });
  assert.equal(overshoot.length, 2);
  assert.ok(overshoot[0].x > far.x && overshoot[0].x <= far.x + 14);
  assert.deepEqual({ x: overshoot[1].x, y: overshoot[1].y }, far);
  assert.equal(overshoot[1].easing, "ease_out");
  assert.equal(planCursorPath(from, far, { speed: 1, rng: sequence(0.9, 0.5, 0.9) }).length, 1, "most long jumps do not");
  assert.equal(planCursorPath(from, to, { speed: 1, rng: sequence(0.9, 0.5, 0.1) }).length, 1, "short moves never do");

  // Nothing to do when already there, unless the cursor shape has to change.
  assert.deepEqual(planCursorPath(from, from, { speed: 1 }), []);
  assert.deepEqual(planCursorPath(from, from, { speed: 1, cursor: "path_down" }), [{ x: 0, y: 0, durationMs: 0, cursor: "path_down" }]);
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

test("motorSpeed scales every duration linearly and 0 removes the motion", () => {
  assert.equal(scaleMs(200, 1), 200);
  assert.equal(scaleMs(200, 2), 100);
  assert.equal(scaleMs(200, 0.5), 400);
  assert.equal(scaleMs(200, 0), 0);

  const from = { x: 0, y: 0 };
  const to = { x: 500, y: 300 };
  const at = (speed: number): number => pathDurationMs(planCursorPath(from, to, { speed, rng: sequence(0.9, 0.5, 0.9) }));
  const normal = at(1);
  assert.ok(normal >= 140 && normal <= 440);
  assert.ok(Math.abs(at(0.5) - normal * 2) < 1e-9);
  assert.ok(Math.abs(at(2) - normal / 2) < 1e-9);

  // Speed 0: a single instant, straight leg (no arc, no overshoot).
  assert.deepEqual(planCursorPath(from, to, { speed: 0, rng: sequence(0.9, 0.5, 0.1) }), [{ x: 500, y: 300, durationMs: 0 }]);

  assert.equal(hoverDwellMs(1, () => 0), 60);
  assert.equal(hoverDwellMs(1, () => 1), 130);
  assert.equal(hoverDwellMs(2, () => 1), 65);
  assert.equal(hoverDwellMs(0, () => 1), 0);

  // The setting itself: one field, validated at the edge.
  assert.equal(new SettingsStore().get().motorSpeed, 1);
  assert.equal(parseMotorSpeed(0), 0);
  assert.equal(parseMotorSpeed(2.5), 2.5);
  for (const bad of [-1, 99, Number.NaN, "2", null, undefined]) {
    assert.equal(parseMotorSpeed(bad), undefined);
  }
});

test("MotorEngine runs tasks one at a time, tracks the cursor and follows the live speed", async () => {
  const plugin = new FakeMotorPlugin();
  let speed = 1;
  const engine = await makeEngine(plugin, () => speed);
  assert.equal(engine.available, true);
  assert.equal(engine.animating, true);
  assert.deepEqual(engine.cursorPosition, { x: 100, y: 100 });

  // Queued together, they still play strictly in order.
  const order: string[] = [];
  const first = engine.run(async (signal) => {
    order.push("first:start");
    await engine.moveCursor({ x: 400, y: 100 }, {}, signal);
    order.push("first:end");
  });
  const second = engine.run(async (signal) => {
    order.push("second:start");
    await engine.moveCursor({ x: 400, y: 300 }, { cursor: "path_down", then: "click", holdMs: 60 }, signal);
    order.push("second:end");
  });
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first:start", "first:end", "second:start", "second:end"]);
  assert.deepEqual(engine.cursorPosition, { x: 400, y: 300 });

  const [moveA, moveB] = plugin.cursorRequests();
  assert.equal(moveA.path[0].durationMs, fittsDurationMs(300, 24));
  assert.equal(moveA.visible, true);
  // The second path starts where the first one ended.
  assert.equal(moveB.path[0].controlX !== undefined, true);
  assert.equal(moveB.path[0].durationMs, fittsDurationMs(200, 24));
  assert.equal(moveB.cursor, "path_down");
  assert.equal(moveB.then, "click");
  assert.equal(moveB.holdMs, 60);

  // Faster: the same move takes half as long, and so does the press.
  speed = 2;
  await engine.run((signal) => engine.moveCursor({ x: 400, y: 100 }, { then: "click", holdMs: 60 }, signal));
  const fast = plugin.cursorRequests().at(-1)!;
  assert.equal(fast.path[0].durationMs, fittsDurationMs(200, 24) / 2);
  assert.equal(fast.holdMs, 30);

  // Speed 0: the cursor still ends up there, in no time, and waits are skipped.
  speed = 0;
  assert.equal(engine.animating, false);
  const before = Date.now();
  await engine.run(async (signal) => {
    await engine.moveCursor({ x: 10, y: 10 }, {}, signal);
    await engine.wait(60_000, signal);
  });
  assert.ok(Date.now() - before < 1000);
  assert.deepEqual(plugin.cursorRequests().at(-1)!.path, [{ x: 10, y: 10, durationMs: 0 }]);
  assert.deepEqual(engine.cursorPosition, { x: 10, y: 10 });

  // A failing task does not block the ones behind it.
  await assert.rejects(engine.run(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await engine.run(async () => "still running"), "still running");
  engine.dispose();
});

test("MotorEngine cancels through an AbortSignal and through cancel()", async () => {
  // A caller's signal stops its own task mid-move and tells the plugin to stop.
  {
    const plugin = new FakeMotorPlugin();
    plugin.timeScale = 1;
    const engine = await makeEngine(plugin);
    const abort = new AbortController();
    const task = engine.run((signal) => engine.moveCursor({ x: 900, y: 500 }, {}, signal), abort.signal);
    setTimeout(() => abort.abort(new Error("neuro changed her mind")), 20);
    const started = Date.now();
    await assert.rejects(task, /neuro changed her mind/);
    assert.ok(Date.now() - started < 120, "does not wait for the move to finish");
    assert.equal(plugin.methods().includes("motor_cancel"), true);
    assert.deepEqual(engine.cursorPosition, { x: 100, y: 100 }, "an unfinished move does not count as arrived");

    // The engine is usable straight away afterwards.
    plugin.timeScale = 0.02;
    await engine.run((signal) => engine.moveCursor({ x: 200, y: 100 }, {}, signal));
    assert.deepEqual(engine.cursorPosition, { x: 200, y: 100 });

    // A signal that is already aborted never reaches the plugin.
    const requestsBefore = plugin.requests.length;
    await assert.rejects(engine.run((signal) => engine.moveCursor({ x: 1, y: 1 }, {}, signal), abort.signal), /changed her mind/);
    assert.equal(plugin.requests.length, requestsBefore);
    engine.dispose();
  }

  // cancel() stops the running task and drops everything queued behind it.
  {
    const plugin = new FakeMotorPlugin();
    plugin.timeScale = 1;
    const engine = await makeEngine(plugin);
    const ran: string[] = [];
    const running = engine.run(async (signal) => {
      ran.push("running");
      await engine.pan({ x: 3200, y: 3200 }, 5000, signal);
    });
    const queued = engine.run(async () => {
      ran.push("queued");
    });
    running.catch(() => {});
    queued.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    await engine.cancel("stop everything");
    await assert.rejects(running, /stop everything/);
    await assert.rejects(queued, /stop everything/);
    assert.deepEqual(ran, ["running"]);

    plugin.timeScale = 0.02;
    assert.equal(await engine.run(async () => "next"), "next", "new work is accepted after a cancel");
    engine.dispose();
  }
});

test("without a motor every step resolves at once and nothing is animated", async () => {
  const plugin = new FakeMotorPlugin();
  plugin.available = false;
  const engine = await makeEngine(plugin);
  assert.equal(engine.available, false);
  assert.equal(engine.animating, false);

  const choreographer = new Choreographer(engine, () => 0.5);
  await engine.run(async (signal) => {
    await engine.moveCursor({ x: 500, y: 500 }, { then: "click" }, signal);
    await engine.pan({ x: 1, y: 1 }, 5000, signal);
    await choreographer.clickWorld({ x: 320, y: 320, z: 0 }, "path_down", {}, signal);
    assert.equal(await choreographer.clickWidget("finances", undefined, "loan_increase", {}, signal), false);
    assert.equal(await choreographer.openWindow("finances"), null);
    await choreographer.closeWindow("finances", undefined, signal);
    await engine.setIdle({ enabled: true });
  });
  assert.deepEqual(plugin.methods(), ["motor_capabilities"], "the plugin is never asked to animate");
  await engine.cancel();
  assert.deepEqual(plugin.methods(), ["motor_capabilities"]);
  engine.dispose();
});

test("Choreographer frames a world position, clicks widgets and closes windows by their X", async () => {
  const plugin = new FakeMotorPlugin();
  const engine = await makeEngine(plugin);
  const choreographer = new Choreographer(engine, () => 0);

  // Comfortably on screen: no pan, straight to the spot.
  await engine.run((signal) => choreographer.clickWorld({ x: 500, y: 300, z: 0 }, "house_down", {}, signal));
  assert.equal(plugin.methods().includes("motor_pan"), false);
  const [approach, click] = plugin.cursorRequests();
  assert.deepEqual({ x: approach.path.at(-1)!.x, y: approach.path.at(-1)!.y }, { x: 500, y: 300 });
  assert.equal(approach.cursor, "house_down");
  assert.equal(click.then, "click");

  // In the outer margin: the camera glides first and the cursor aims at the new position.
  plugin.requests.length = 0;
  let panned = false;
  plugin.project = (p) => (panned ? { x: 500, y: 300, visible: true } : { x: p.x, y: p.y, visible: true });
  const originalRequest = plugin.request.bind(plugin);
  plugin.request = (async (method: IpcMethod, params: never) => {
    const result = await originalRequest(method, params);
    if (method === "motor_pan") panned = true;
    return result;
  }) as typeof plugin.request;
  await engine.run((signal) => choreographer.clickWorld({ x: 990, y: 300, z: 0 }, "path_down", { quick: true }, signal));
  assert.deepEqual(plugin.methods().slice(0, 3), ["motor_world_to_screen", "motor_pan", "motor_world_to_screen"]);
  const quick = plugin.cursorRequests();
  assert.equal(quick.length, 1, "a quick click is one request: move and click together");
  assert.equal(quick[0].then, "click");
  assert.deepEqual({ x: quick[0].path.at(-1)!.x, y: quick[0].path.at(-1)!.y }, { x: 500, y: 300 });

  // Widgets: aimed at the centre; unusable ones are refused without moving.
  plugin.requests.length = 0;
  plugin.windows.set("finances", {
    kind: "finances",
    number: 0,
    x: 100,
    y: 100,
    width: 300,
    height: 200,
    page: 0,
    widgets: {
      close: { onPage: true, index: 2, left: 380, top: 102, right: 392, bottom: 114, isVisible: true, isDisabled: false, isPressed: false },
      loan_increase: { onPage: true, index: 12, left: 200, top: 250, right: 210, bottom: 260, isVisible: true, isDisabled: false, isPressed: false },
      campaign_1: { onPage: false, page: 4 },
      tab_6: { onPage: true, index: 9, left: 0, top: 0, right: 0, bottom: 0, isVisible: true, isDisabled: true, isPressed: false },
    },
  });
  await engine.run(async (signal) => {
    assert.equal(await choreographer.clickWidget("finances", undefined, "campaign_1", {}, signal), false);
    assert.equal(await choreographer.clickWidget("finances", undefined, "tab_6", {}, signal), false);
    assert.equal(await choreographer.clickWidget("finances", undefined, "nope", {}, signal), false);
  });
  assert.equal(plugin.cursorRequests().length, 0);

  await engine.run(async (signal) => {
    assert.equal(await choreographer.clickWidget("finances", undefined, "loan_increase", {}, signal), true);
  });
  const toWidget = plugin.cursorRequests()[0];
  assert.deepEqual({ x: toWidget.path.at(-1)!.x, y: toWidget.path.at(-1)!.y }, { x: 205, y: 255 });
  assert.equal(plugin.cursorRequests()[1].sound, false, "the widget makes the click sound, not the cursor");
  const pressed = plugin.requests.find((r) => r.method === "motor_click_widget")!.params as IpcParams<"motor_click_widget">;
  assert.equal(pressed.activate, false, "a click changes nothing in the game unless asked to");

  // Closing clicks the X for real, and the window is gone afterwards.
  plugin.requests.length = 0;
  await engine.run((signal) => choreographer.closeWindow("finances", undefined, signal));
  const closing = plugin.requests.find((r) => r.method === "motor_click_widget")!.params as IpcParams<"motor_click_widget">;
  assert.equal(closing.key, "close");
  assert.equal(closing.activate, true);
  assert.equal(plugin.windows.has("finances"), false);
  assert.equal(plugin.methods().includes("motor_close_window"), false, "no forced close when the click worked");
  engine.dispose();
});

test("MotorStage walks the cursor through build steps, glides the camera, and falls back cleanly", async () => {
  const step = (kind: BuildStep["kind"], x: number, y: number): BuildStep => ({
    kind,
    tile: { x, y },
    z: 112,
    call: { action: "noop", args: {} },
    usesRide: false,
  });

  // With a motor: highlight, then move to the tile's centre and click with the right tool.
  {
    const plugin = new FakeMotorPlugin();
    plugin.project = (p) => ({ x: p.x, y: p.y, visible: true });
    let speed = 1;
    const engine = await makeEngine(plugin, () => speed);
    const stage = new MotorStage(plugin.asClient(), engine, { rng: () => 0 });
    assert.equal(stage.instant, false);

    await stage.presentBuildStep(step("entrance", 10, 9), { index: 0, total: 3 });
    await stage.presentBuildStep(step("path", 11, 9), { index: 1, total: 3 });
    await stage.presentBuildStep({ kind: "open", call: { action: "noop", args: {} }, usesRide: true }, { index: 2, total: 3 });
    assert.deepEqual(plugin.highlights, [[{ x: 10, y: 9 }], [{ x: 11, y: 9 }]]);
    const projected = plugin.requests.find((r) => r.method === "motor_world_to_screen")!.params as IpcParams<"motor_world_to_screen">;
    assert.deepEqual(projected.points, [{ x: 10 * 32 + 16, y: 9 * 32 + 16, z: 112 }]);
    const moves = plugin.cursorRequests();
    assert.deepEqual(moves.map((m) => m.cursor ?? null), ["entrance_down", null, "path_down"]);
    assert.deepEqual(moves.map((m) => m.then ?? null), [null, "click", "click"], "paths are clicked in one quick gesture");

    // A deliberate focus glides; one that changes zoom uses the plain camera call.
    plugin.requests.length = 0;
    await stage.focus({ x: 640, y: 640 });
    const pan = plugin.requests.find((r) => r.method === "motor_pan")!.params as IpcParams<"motor_pan">;
    assert.equal(pan.durationMs, 700);
    assert.equal("z" in pan, false, "the plugin supplies the land height");
    assert.equal(stage.canAutoPan(), false);
    await stage.focus({ x: 640, y: 640, zoom: 1 });
    assert.deepEqual(plugin.focuses, [{ x: 640, y: 640, zoom: 1 }]);

    // An aborted build step rejects with the signal's reason.
    const abort = new AbortController();
    abort.abort(new Error("stopping"));
    await assert.rejects(stage.presentBuildStep(step("track", 12, 9), { index: 0, total: 1, signal: abort.signal }), /stopping/);

    // Speed 0 turns the stage instant: nothing is presented, builds may be batched.
    speed = 0;
    plugin.requests.length = 0;
    assert.equal(stage.instant, true);
    await stage.presentBuildStep(step("path", 13, 9), { index: 0, total: 1 });
    assert.deepEqual(plugin.requests, []);
    engine.dispose();
  }

  // Without a motor it is the Phase 1 viewport stage: highlight and pause, plain camera calls.
  {
    const plugin = new FakeMotorPlugin();
    plugin.available = false;
    const engine = await makeEngine(plugin);
    const stage = new MotorStage(plugin.asClient(), engine, { buildDurationMs: 0, minStepMs: 1, maxStepMs: 1 });
    assert.equal(stage.instant, false);
    await stage.presentBuildStep(step("path", 3, 4), { index: 0, total: 1 });
    await stage.focus({ x: 320, y: 320 });
    assert.deepEqual(plugin.highlights, [[{ x: 3, y: 4 }]]);
    assert.deepEqual(plugin.focuses, [{ x: 320, y: 320 }]);
    assert.deepEqual(plugin.methods(), ["motor_capabilities"]);
    engine.dispose();
  }
});

test("path pieces: which slope button continues a path, and at what height a piece is left", async () => {
  const { exitHeight, pitchFor } = await import("../packages/orchestrator/src/motor/ui-builder.ts");
  const flat = { x: 320, y: 320, z: 112, slope: 0 };
  // Direction 2 is +x. A piece that rises towards +x is left 16 higher that way, and at its base the other way.
  const ramp = { x: 320, y: 320, z: 112, slope: 4 | 2 };
  assert.equal(exitHeight(flat, 1), 112);
  assert.equal(exitHeight(ramp, 2), 128);
  assert.equal(exitHeight(ramp, 0), 112);
  assert.equal(exitHeight(ramp, 1), null, "a sloped piece has no way out sideways");

  // Continuing in direction 2 from height 112:
  assert.equal(pitchFor({ x: 352, y: 320, z: 112, slope: 0 }, 2, 112), 0, "level");
  assert.equal(pitchFor({ x: 352, y: 320, z: 112, slope: 4 | 2 }, 2, 112), 1, "up: rises the way it is built");
  assert.equal(pitchFor({ x: 352, y: 320, z: 96, slope: 4 | 0 }, 2, 112), 2, "down: sits a step lower and rises back towards the start");
  assert.equal(pitchFor({ x: 352, y: 320, z: 128, slope: 0 }, 2, 112), null, "a level piece at another height cannot follow");
  assert.equal(pitchFor({ x: 352, y: 320, z: 112, slope: 4 | 1 }, 2, 112), null, "nor one that slopes sideways");
});
