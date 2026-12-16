import type {
  IpcEvent,
  IpcMethod,
  IpcParams,
  IpcResult,
  MotorActionEntry,
  MotorCapabilitiesResult,
  MotorClickWidgetParams,
  MotorCursor,
  MotorCursorParams,
  MotorEasing,
  MotorIdleParams,
  MotorListItem,
  MotorLocateParams,
  MotorOpenWindowParams,
  MotorPickResult,
  MotorUiState,
  MotorWindowInfo,
  MotorWindowKind,
  ScreenXY,
  WorldXYZ,
} from "@neuro-coaster/protocol";
import { abortReason, sleep } from "../stage/sleep.ts";
import { pathDurationMs, planCursorPath, scaleMs, type Rng } from "./trajectories.ts";

/** The part of `IpcClient` the motor needs; tests substitute a fake. */
export interface MotorLink {
  request<M extends IpcMethod>(method: M, params: IpcParams<M>, timeoutMs?: number): Promise<IpcResult<M>>;
  onEvent(listener: (evt: IpcEvent) => void): () => void;
}

export interface MotorEngineOptions {
  client: MotorLink;
  /** Live `motorSpeed` setting: 1 is normal, 2 twice as fast, 0 skips all motion. */
  getSpeed: () => number;
  rng?: Rng;
}

export interface MoveCursorOptions {
  targetWidth?: number;
  cursor?: MotorCursor;
  then?: MotorCursorParams["then"];
  additionTarget?: WorldXYZ;
  /** Unscaled; divided by the speed like every other duration. */
  holdMs?: number;
  sound?: boolean;
}

interface Waiter {
  resolve: (cancelled: boolean) => void;
}

/** Slack added to an animation's expected length before its event is given up on. */
const DONE_GRACE_MS = 1500;
/** How often `waitFor` looks again; the game ticks every 25 ms. */
const POLL_MS = 30;

/**
 * Owns the virtual cursor and camera glides.
 *
 * - `run()` is the queue: tasks execute one at a time, in order, so two
 *   sequences can never fight over the cursor.
 * - The methods below it are the steps a task is made of. Each one that
 *   animates sends a single request and waits for the plugin's `motor_done`.
 * - `cancel()` stops the running task and drops the queued ones.
 *
 * When the game has no motor (stock build, headless) or the speed is 0, every
 * step resolves at once without animating, so callers need no special case.
 */
export class MotorEngine {
  private readonly client: MotorLink;
  private readonly getSpeed: () => number;
  private readonly rng: Rng;

  private capabilities: MotorCapabilitiesResult = { available: false, reason: "not initialised" };
  private unsubscribe: (() => void) | null = null;
  private nextId = 1;
  private readonly waiters = new Map<number, Waiter>();
  private tail: Promise<unknown> = Promise.resolve();
  private epoch = new AbortController();
  private cursor: ScreenXY = { x: 0, y: 0 };
  private capturing = false;
  /** Tasks queued or running. */
  private pending = 0;
  /** Tasks ever queued. */
  private started = 0;
  /** The idle task in progress, if any; real work aborts it. */
  private idleTask: AbortController | null = null;

  constructor(options: MotorEngineOptions) {
    this.client = options.client;
    this.getSpeed = options.getSpeed;
    this.rng = options.rng ?? Math.random;
  }

  /** Asks the plugin whether it has a motor. Call once the IPC link is up. */
  async init(): Promise<MotorCapabilitiesResult> {
    this.unsubscribe?.();
    this.unsubscribe = this.client.onEvent((evt) => {
      if (evt.event !== "motor_done") return;
      if (evt.payload.cursor) this.cursor = evt.payload.cursor;
      const waiter = this.waiters.get(evt.payload.id);
      if (waiter) {
        this.waiters.delete(evt.payload.id);
        waiter.resolve(evt.payload.cancelled);
      }
    });
    this.capabilities = await this.client.request("motor_capabilities", {});
    if (this.capabilities.cursor) {
      this.cursor = { x: this.capabilities.cursor.x, y: this.capabilities.cursor.y };
    }
    return this.capabilities;
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.epoch.abort(new Error("Motor disposed"));
    for (const waiter of this.waiters.values()) waiter.resolve(true);
    this.waiters.clear();
  }

  /** The patched build is running and answered `motor_capabilities`. */
  get available(): boolean {
    return this.capabilities.available;
  }

  get speed(): number {
    const speed = this.getSpeed();
    return Number.isFinite(speed) && speed > 0 ? speed : 0;
  }

  /** The game can guard a furniture right-click by tile and height. */
  get canRemoveAddition(): boolean {
    return this.capabilities.canRemoveAddition === true;
  }

  /** The game build can drive its own construction windows (pointer capture). */
  get canCapture(): boolean {
    return this.available && (this.capabilities.version ?? 0) >= 2;
  }

  /** The game build can also drive its management windows (lists, dropdown entries, text prompts). */
  get canOperate(): boolean {
    return this.available && (this.capabilities.version ?? 0) >= 3;
  }

  /** `neuroMotor.version` of the running game, if it has one. */
  get version(): number | undefined {
    return this.capabilities.version;
  }

  /** Why there is no motor (`headless`, `unpatched`, an unsupported version), when there is none. */
  get unavailableReason(): string | undefined {
    return this.available ? undefined : this.capabilities.reason;
  }

  /** Whether a task is queued or running. */
  get busy(): boolean {
    return this.pending > 0;
  }

  /** Includes work added while an earlier gesture was finishing. */
  async whenIdle(): Promise<void> {
    while (this.busy) await this.tail;
  }

  /** Goes up with every task queued; lets a watcher notice work that came and went. */
  get activity(): number {
    return this.started;
  }

  /** Whether the virtual cursor currently is the game's pointer. */
  get captured(): boolean {
    return this.capturing;
  }

  /** Whether steps are animated right now. */
  get animating(): boolean {
    return this.available && this.speed > 0;
  }

  /** Where the cursor was last left. */
  get cursorPosition(): ScreenXY {
    return this.cursor;
  }

  /**
   * Queues a task. It receives a signal that fires if `signal` does or if the
   * engine is cancelled; every step it calls should be given that signal.
   */
  run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    // Real work never waits behind idle motion.
    this.idleTask?.abort(new Error("Motor needed"));
    const epoch = this.epoch.signal;
    const combined = signal ? AbortSignal.any([signal, epoch]) : epoch;
    this.pending++;
    this.started++;
    const result = this.tail
      .then(() => {
        combined.throwIfAborted();
        return task(combined);
      })
      .finally(() => {
        this.pending--;
      });
    // The queue itself never rejects; each caller sees its own task's outcome.
    this.tail = result.catch(() => {});
    return result;
  }

  /**
   * Runs a task only if nothing else wants the motor, and drops it the moment
   * something does. Resolves false when it did not run to the end.
   */
  async runIdle(task: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
    if (this.busy || this.idleTask || !this.animating) return false;
    const controller = new AbortController();
    this.idleTask = controller;
    const signal = AbortSignal.any([controller.signal, this.epoch.signal]);
    const result = this.tail.then(() => {
      signal.throwIfAborted();
      return task(signal);
    });
    this.tail = result.catch(() => {});
    try {
      await result;
      return !signal.aborted;
    } catch (err) {
      if (signal.aborted) return false;
      throw err;
    } finally {
      this.idleTask = null;
    }
  }

  /** Stops the running task where it is and discards everything queued behind it. */
  async cancel(reason = "Motor cancelled"): Promise<void> {
    this.epoch.abort(new Error(reason));
    this.epoch = new AbortController();
    if (!this.available) return;
    const result = await this.client.request("motor_cancel", {});
    if (result.cursor) this.cursor = result.cursor;
  }

  /** Moves the cursor to a screen point along a human-looking path. */
  async moveCursor(to: ScreenXY, options: MoveCursorOptions = {}, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.available) return;
    const speed = this.speed;
    const path = planCursorPath(this.cursor, to, {
      speed,
      rng: this.rng,
      ...(options.targetWidth !== undefined ? { targetWidth: options.targetWidth } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
    });
    const holdMs = options.holdMs !== undefined ? scaleMs(options.holdMs, speed) : undefined;
    const id = this.nextId++;
    const params: MotorCursorParams = {
      id,
      path,
      visible: true,
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.additionTarget ? { additionTarget: options.additionTarget } : {}),
      ...(options.then ? { then: options.then } : {}),
      ...(holdMs !== undefined ? { holdMs } : {}),
      ...(options.sound !== undefined ? { sound: options.sound } : {}),
    };
    const finished = await this.animate(id, pathDurationMs(path), signal, () => this.client.request("motor_cursor", params));
    if (finished) this.cursor = { x: to.x, y: to.y };
  }

  /** Press at the first centre and visit every remaining centre with the button down.
   * Straight legs keep the brush inside cardinally adjacent tiles, including at turns. */
  async dragThrough(points: ScreenXY[], signal: AbortSignal): Promise<void> {
    if (!points.length) return;
    const [start, ...rest] = points;
    await this.moveCursor(start, { targetWidth: 12 }, signal);
    try {
      await this.cursorAction("press", {}, signal);
      signal.throwIfAborted();
      if (rest.length) {
        const path = rest.map(({ x, y }) => ({ x, y, durationMs: Math.max(50, scaleMs(40, this.speed)) }));
        const id = this.nextId++;
        const finished = await this.animate(id, pathDurationMs(path), signal, () =>
          this.client.request("motor_cursor", { id, path }),
        );
        if (!finished) throw new Error("Drag interrupted");
        this.cursor = points.at(-1)!;
      }
    } finally {
      // Release in place, even when cancellation interrupted a leg.
      await this.client.request("motor_cursor", { id: this.nextId++, path: [], then: "release" });
    }
  }

  async projectPatrol(points: WorldXYZ[]) {
    return this.client.request("motor_world_to_screen", { points, patrol: true });
  }

  /** Presses, clicks or releases the cursor where it is. */
  cursorAction(then: NonNullable<MotorCursorParams["then"]>, options: Omit<MoveCursorOptions, "then" | "targetWidth"> = {}, signal?: AbortSignal): Promise<void> {
    return this.moveCursor(this.cursor, { ...options, then }, signal);
  }

  /** Glides the camera so a world position is centred. `durationMs` is already scaled. */
  async pan(target: Omit<WorldXYZ, "z"> & { z?: number }, durationMs: number, signal?: AbortSignal, easing?: MotorEasing): Promise<void> {
    signal?.throwIfAborted();
    if (!this.available) return;
    const id = this.nextId++;
    await this.animate(id, durationMs, signal, () =>
      this.client.request("motor_pan", {
        id,
        x: target.x,
        y: target.y,
        ...(target.z !== undefined ? { z: target.z } : {}),
        durationMs,
        ...(easing ? { easing } : {}),
      }),
    );
  }

  /** Waits `ms` at speed 1, less when faster, not at all at speed 0. */
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    return sleep(scaleMs(ms, this.speed), signal);
  }

  async openWindow(params: MotorOpenWindowParams): Promise<MotorWindowInfo | null> {
    if (!this.available) return null;
    return (await this.client.request("motor_open_window", params)).window;
  }

  async inspectWindow(kind: MotorWindowKind, number?: number): Promise<MotorWindowInfo | null> {
    if (!this.available) return null;
    return (await this.client.request("motor_inspect_window", withNumber(kind, number))).window;
  }

  async pressWidget(params: MotorClickWidgetParams): Promise<boolean> {
    if (!this.available) return false;
    const holdMs = params.holdMs !== undefined ? scaleMs(params.holdMs, this.speed) : undefined;
    return (await this.client.request("motor_click_widget", { ...params, ...(holdMs !== undefined ? { holdMs } : {}) })).clicked;
  }

  async closeWindow(kind: MotorWindowKind, number?: number): Promise<boolean> {
    if (!this.available) return false;
    return (await this.client.request("motor_close_window", withNumber(kind, number))).closed;
  }

  /** Projects world positions to the screen; null when there is no motor. */
  async worldToScreen(points: WorldXYZ[]): Promise<{ points: Array<ScreenXY & { visible: boolean }>; screen: { width: number; height: number } } | null> {
    if (!this.available) return null;
    const result = await this.client.request("motor_world_to_screen", { points });
    if (result.points.length !== points.length || !result.screen) return null;
    return { points: result.points, screen: result.screen };
  }

  /**
   * Makes the virtual cursor the game's pointer (or hands the pointer back).
   * While captured, cursor clicks are real clicks. Returns whether it is captured now.
   */
  async capture(enabled: boolean): Promise<boolean> {
    if (!this.canCapture) return false;
    if (!enabled && !this.capturing) return false;
    this.capturing = (await this.client.request("motor_capture", { enabled })).captured;
    return this.capturing;
  }

  /** Pins the height (and footpath slope) the construction tools build at; null unpins. */
  async setPlacement(z: number | null, pathSlope = 0): Promise<void> {
    if (!this.canCapture) return;
    await this.client.request("motor_placement", z === null ? { z } : { z, pathSlope });
  }

  async resetConstructionView(underground: boolean): Promise<void> {
    if (this.canCapture) await this.client.request("motor_placement", { z: null, underground });
  }

  async uiState(): Promise<MotorUiState | null> {
    if (!this.canCapture) return null;
    return (await this.client.request("motor_ui_state", {})).state;
  }

  async locate(params: MotorLocateParams): Promise<MotorListItem | null> {
    if (!this.canCapture) return null;
    return (await this.client.request("motor_locate", params)).item;
  }

  /** What the main view shows at a screen point, and whether a click there reaches the world. */
  async pick(point: ScreenXY, options: { entities?: boolean; peepDrop?: boolean } = {}): Promise<MotorPickResult | null> {
    if (!this.canCapture) return null;
    return this.client.request("motor_pick", {
      x: Math.round(point.x),
      y: Math.round(point.y),
      ...(options.peepDrop ? { peepDrop: true } : {}),
      ...(options.entities ? { entities: true } : {}),
    });
  }

  /** Replaces what the open text prompt holds; false when there is none. */
  async typeText(text: string): Promise<boolean> {
    if (!this.canOperate) return false;
    return (await this.client.request("motor_type_text", { text })).typed;
  }

  /** Sequence number of the newest action the game has run. */
  async actionMark(): Promise<number> {
    if (!this.canCapture) return 0;
    return (await this.client.request("motor_actions", { after: Number.MAX_SAFE_INTEGER })).seq;
  }

  /** Actions the game has really run (no ghost previews) since a mark. */
  async actionsSince(mark: number): Promise<MotorActionEntry[]> {
    if (!this.canCapture) return [];
    return (await this.client.request("motor_actions", { after: mark })).entries;
  }

  /**
   * Polls until `probe` returns something other than null/false/undefined, or
   * the time is up (real milliseconds: the game does not hurry with the speed).
   */
  async waitFor<T>(probe: () => Promise<T | null | false | undefined>, timeoutMs: number, signal?: AbortSignal): Promise<T | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      const value = await probe();
      if (value !== null && value !== false && value !== undefined) return value;
      if (Date.now() >= deadline) return null;
      await sleep(POLL_MS, signal);
    }
  }

  async setIdle(params: MotorIdleParams): Promise<void> {
    if (!this.available) return;
    await this.client.request("motor_idle", params);
  }

  /**
   * Starts an animation and waits for its `motor_done`. Resolves true when it
   * played to the end. If the event never arrives the wait ends anyway, a
   * little after the animation should have finished, so a lost message cannot
   * stall the queue.
   */
  private async animate(id: number, expectedMs: number, signal: AbortSignal | undefined, start: () => Promise<{ accepted: boolean }>): Promise<boolean> {
    let onAbort: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    const done = new Promise<boolean>((resolve, reject) => {
      this.waiters.set(id, { resolve: (cancelled) => resolve(!cancelled) });
      timer = setTimeout(() => resolve(true), expectedMs + DONE_GRACE_MS);
      onAbort = () => reject(abortReason(signal));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    // Attach now: an abort may arrive while the start request is still in flight.
    done.catch(() => {});

    try {
      const started = await start();
      if (!started.accepted) return false;
      return await done;
    } catch (err) {
      if (signal?.aborted) {
        // Leave the cursor where it is rather than letting the animation play on.
        void this.client.request("motor_cancel", {}).then(
          (result) => {
            if (result.cursor) this.cursor = result.cursor;
          },
          () => {},
        );
      }
      throw err;
    } finally {
      this.waiters.delete(id);
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }
}

function withNumber(kind: MotorWindowKind, number: number | undefined): { kind: MotorWindowKind; number?: number } {
  return number === undefined ? { kind } : { kind, number };
}
