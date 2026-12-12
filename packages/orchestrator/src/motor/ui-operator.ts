import {
  type EngineActionCall,
  type EngineActionResult,
  type MotorActionEntry,
  type MotorListItem,
  type MotorLocateParams,
  type MotorWidgetInfo,
  type MotorWindowInfo,
  type MotorWindowKind,
  type ScreenXY,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import { MOTOR_TIMING } from "./trajectories.ts";
import { UiFlowError, WorldSight, type WorldSightOptions } from "./world-sight.ts";

/** Real milliseconds the game is given to react to a click (open a window, show a dropdown). */
const REACT_MS = 2500;
/** A click that runs a game action shows up in the action log within this, or did nothing. */
const ACTION_MS = 1500;
/** Pause between two key strokes at speed 1. */
const KEY_MS = 55;
/** Most clicks one spinner change may take before the value is typed in instead. */
export const MAX_SPINNER_CLICKS = 12;

/** Windows the operator opens, innermost first: what a flow may leave behind. */
const OPERATOR_WINDOWS: readonly MotorWindowKind[] = [
  "dropdown",
  "sign",
  "text_input",
  "ride_prompt",
  "staff_fire_prompt",
  "new_campaign",
];

export { UiFlowError };

export interface OpenWindow {
  kind: MotorWindowKind;
  number?: number;
}

/** `value` when it is a finite number. */
export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

type Rect = { left: number; top: number; right: number; bottom: number };

function hasRect<T extends Partial<Rect>>(value: T): value is T & Rect {
  return (
    value.left !== undefined && value.top !== undefined && value.right !== undefined && value.bottom !== undefined
  );
}

function centre(rect: Rect): ScreenXY {
  return { x: Math.round((rect.left + rect.right) / 2), y: Math.round((rect.top + rect.bottom) / 2) };
}

export function resultOf(entry: MotorActionEntry): EngineActionResult {
  return {
    ok: entry.ok,
    error: entry.ok ? 0 : 1,
    cost: entry.cost,
    ...(entry.error ? { errorMessage: entry.error } : {}),
    ...(entry.ride !== undefined || entry.peep !== undefined
      ? {
          data: {
            ...(entry.ride !== undefined ? { ride: entry.ride } : {}),
            ...(entry.peep !== undefined ? { peep: entry.peep } : {}),
          },
        }
      : {}),
  };
}

/**
 * The hands that work the game's management windows: open one from the
 * toolbar, switch tabs, click buttons, tick checkboxes, step spinners, pick
 * dropdown entries, type into the rename prompt, confirm, close. Every click
 * is a real one (pointer capture), so each method reports what the game did
 * rather than what was intended, and the flows built on them check the
 * action log.
 *
 * Methods are steps of one `engine.run()` task and take its signal.
 */
export class UiOperator {
  readonly engine: MotorEngine;
  readonly choreographer: Choreographer;
  readonly sight: WorldSight;
  /** Windows opened by flows and not closed yet, oldest first. */
  private readonly opened: OpenWindow[] = [];

  constructor(engine: MotorEngine, choreographer: Choreographer) {
    this.engine = engine;
    this.choreographer = choreographer;
    this.sight = new WorldSight(engine, choreographer);
  }

  /** Whether the game can be operated this way right now. */
  get usable(): boolean {
    return this.engine.canOperate && this.engine.animating;
  }

  /** Whether any flow left a window open or changed a view option. */
  get hasOpenWindows(): boolean {
    return this.opened.length > 0 || this.sight.hasActiveSeeThrough;
  }

  private remember(kind: MotorWindowKind, number?: number): void {
    if (this.opened.some((w) => w.kind === kind && w.number === number)) return;
    this.opened.push(number === undefined ? { kind } : { kind, number });
  }

  /** Registers an externally opened window so `settle()` / `dropEverything()` cleans it up. */
  trackWindow(kind: MotorWindowKind, number?: number): void {
    this.remember(kind, number);
  }

  private forget(kind: MotorWindowKind, number?: number): void {
    const index = this.opened.findIndex((w) => w.kind === kind && w.number === number);
    if (index >= 0) this.opened.splice(index, 1);
  }

  /** Takes the pointer, and puts away anything a tool or an earlier flow left in the way. */
  async prepare(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!(await this.engine.capture(true))) throw new UiFlowError("pointer capture refused");
    await this.engine.setPlacement(null);
    for (const kind of OPERATOR_WINDOWS) {
      if (!this.opened.some((w) => w.kind === kind) && (await this.engine.inspectWindow(kind))) {
        await this.engine.closeWindow(kind);
      }
    }
  }

  /** Waits for the game to get somewhere, or gives the flow up. */
  async need<T>(what: string, probe: () => Promise<T | null | false | undefined>, signal: AbortSignal, ms = REACT_MS): Promise<T> {
    const value = await this.engine.waitFor(probe, ms, signal);
    if (value === null) throw new UiFlowError(`${what} did not happen`);
    return value;
  }

  inspect(kind: MotorWindowKind, number?: number): Promise<MotorWindowInfo | null> {
    return this.engine.inspectWindow(kind, number);
  }

  async widget(kind: MotorWindowKind, number: number | undefined, key: string): Promise<MotorWidgetInfo | null> {
    return (await this.inspect(kind, number))?.widgets?.[key] ?? null;
  }

  /**
   * Opens a window with its toolbar button. When the button is not there
   * (hidden by a narrow screen, say) the window is opened directly instead.
   */
  async openFromToolbar(toolbarKey: string, kind: MotorWindowKind, signal: AbortSignal): Promise<MotorWindowInfo> {
    const already = await this.inspect(kind);
    if (already) {
      // Still open from an earlier step of the same scene.
      this.remember(kind);
      return already;
    }
    // Noted first: if the flow is cut short the window must still be found and closed.
    this.remember(kind);
    if (await this.choreographer.clickWidget("top_toolbar", undefined, toolbarKey, {}, signal)) {
      const opened = await this.engine.waitFor(() => this.inspect(kind), REACT_MS, signal);
      if (opened) {
        this.remember(kind);
        return opened;
      }
    }
    const direct = await this.engine.openWindow({ kind });
    if (!direct) throw new UiFlowError(`the ${kind} window did not open`);
    this.remember(kind);
    return (await this.inspect(kind)) ?? direct;
  }

  /**
   * Notes a window the game opens by itself (or is about to), so it gets
   * closed with the rest. Safe to call before it is there.
   */
  adopt(kind: MotorWindowKind, number?: number): void {
    this.remember(kind, number);
  }

  /** Switches a window to a page by clicking its tab. */
  async selectTab(kind: MotorWindowKind, number: number | undefined, page: number, signal: AbortSignal): Promise<void> {
    const info = await this.inspect(kind, number);
    if (!info) throw new UiFlowError(`the ${kind} window is not open`);
    if (info.page === page) return;
    if (!(await this.choreographer.clickWidget(kind, number, `tab_${page + 1}`, {}, signal))) {
      throw new UiFlowError(`the ${kind} window has no tab ${page + 1} to click`);
    }
    await this.need(`switching the ${kind} window to tab ${page + 1}`, async () => (await this.inspect(kind, number))?.page === page, signal);
  }

  /** Clicks a widget for real. Throws when it cannot be clicked. */
  async click(kind: MotorWindowKind, number: number | undefined, key: string, signal: AbortSignal): Promise<void> {
    if (!(await this.choreographer.clickWidget(kind, number, key, {}, signal))) {
      throw new UiFlowError(`"${key}" of the ${kind} window cannot be clicked`);
    }
  }

  /** Whether a widget can be clicked right now. */
  async clickable(kind: MotorWindowKind, number: number | undefined, key: string): Promise<boolean> {
    const widget = await this.widget(kind, number, key);
    return !!widget && widget.onPage && widget.isVisible === true && widget.isDisabled !== true;
  }

  /**
   * Clicks a widget and waits for the game action it should run. Returns the
   * log entry, or null when the click ran nothing of that name.
   */
  async clickForAction(
    kind: MotorWindowKind,
    number: number | undefined,
    key: string,
    action: string,
    signal: AbortSignal,
    matches: (entry: MotorActionEntry) => boolean = () => true,
  ): Promise<MotorActionEntry | null> {
    const mark = await this.engine.actionMark();
    await this.click(kind, number, key, signal);
    return this.awaitAction(mark, action, signal, matches);
  }

  awaitAction(
    mark: number,
    action: string,
    signal: AbortSignal,
    matches: (entry: MotorActionEntry) => boolean = () => true,
    ms = ACTION_MS,
  ): Promise<MotorActionEntry | null> {
    return this.engine.waitFor(
      async () => (await this.engine.actionsSince(mark)).find((e) => e.action === action && matches(e)) ?? null,
      ms,
      signal,
    );
  }

  /** Ticks or clears a checkbox (or any button that stays pressed). Returns whether it had to click. */
  async setChecked(kind: MotorWindowKind, number: number | undefined, key: string, wanted: boolean, signal: AbortSignal): Promise<boolean> {
    const before = await this.widget(kind, number, key);
    if (!before || !before.onPage) throw new UiFlowError(`"${key}" of the ${kind} window is not showing`);
    if ((before.isPressed === true) === wanted) return false;
    await this.click(kind, number, key, signal);
    await this.need(
      `"${key}" becoming ${wanted ? "ticked" : "cleared"}`,
      async () => ((await this.widget(kind, number, key))?.isPressed === true) === wanted,
      signal,
    );
    return true;
  }

  /**
   * Clicks one arrow of a spinner `clicks` times, each a real click that
   * must run `action`. Returns the last log entry, or null if a click ran nothing.
   */
  async stepSpinner(
    kind: MotorWindowKind,
    number: number | undefined,
    key: string,
    clicks: number,
    action: string,
    signal: AbortSignal,
  ): Promise<MotorActionEntry | null> {
    if (!(await this.choreographer.hoverWidget(kind, number, key, signal))) {
      throw new UiFlowError(`"${key}" of the ${kind} window cannot be clicked`);
    }
    let last: MotorActionEntry | null = null;
    for (let i = 0; i < clicks; i++) {
      const mark = await this.engine.actionMark();
      await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
      last = await this.awaitAction(mark, action, signal);
      if (!last || !last.ok) return last;
      await this.engine.wait(MOTOR_TIMING.quickPressMs, signal);
    }
    return last;
  }

  /**
   * Opens a dropdown by pressing its button, slides to an entry and lets go
   * there, the way the game's menus are used. Returns false when the entry
   * is not offered.
   */
  async chooseFromDropdown(
    kind: MotorWindowKind,
    number: number | undefined,
    key: string,
    entry: Pick<MotorLocateParams, "index" | "text" | "value" | "terrainSurface" | "viewOption" | "trackType"> | "last",
    signal: AbortSignal,
  ): Promise<boolean> {
    const { engine, choreographer } = this;
    if (!(await choreographer.hoverWidget(kind, number, key, signal))) {
      throw new UiFlowError(`"${key}" of the ${kind} window cannot be clicked`);
    }
    await engine.cursorAction("press", {}, signal);
    let chosen = false;
    try {
      const open = await engine.waitFor(async () => (await engine.uiState())?.dropdown ?? null, REACT_MS, signal);
      const item = open ? await engine.locate({
        kind: "dropdown", ...(entry === "last" ? { index: open.count - 1 } : entry),
      }) : null;
      if (item && item.ready && hasRect(item)) {
        await engine.moveCursor(centre(item), { targetWidth: item.bottom - item.top + 1 }, signal);
        await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
        chosen = true;
      }
    } finally {
      if (!chosen) {
        // Letting go over the button would pick the default entry; move off the menu first.
        const state = await engine.uiState().catch(() => null);
        if (state?.dropdown) await engine.closeWindow("dropdown").catch(() => false);
      }
      await engine.cursorAction("release", {}).catch(() => {});
    }
    await engine.wait(MOTOR_TIMING.releaseMs, signal);
    return chosen;
  }

  async setToolSize(kind: MotorWindowKind, wanted: number, signal: AbortSignal): Promise<boolean> {
    const state = await this.engine.uiState();
    const current = state?.land?.size;
    if (current === undefined) return false;
    if (current === wanted) return true;

    const diff = wanted - current;
    if (Math.abs(diff) <= 6) {
      const key = diff > 0 ? "size_increase" : "size_decrease";
      if (!(await this.clickable(kind, undefined, key))) return false;
      if (!(await this.choreographer.hoverWidget(kind, undefined, key, signal))) return false;
      for (let i = 0; i < Math.abs(diff); i++) {
        await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
        await this.engine.wait(MOTOR_TIMING.quickPressMs, signal);
      }
    } else if (await this.clickable(kind, undefined, "size")) {
      await this.click(kind, undefined, "size", signal);
      await this.typeAndConfirm(String(wanted), signal);
    } else {
      return false;
    }
    const after = (await this.engine.uiState())?.land?.size;
    return after === wanted;
  }

  /**
   * Fills in the open text prompt, a key stroke at a time, and clicks OK.
   * Throws when no prompt is open.
   */
  async typeAndConfirm(text: string, signal: AbortSignal, beforeConfirm?: () => Promise<void>): Promise<void> {
    const { engine } = this;
    const prompt = await this.need("the text prompt opening", async () => (await engine.uiState())?.textInput ?? null, signal);
    const wanted = prompt.maxLength > 0 ? text.slice(0, prompt.maxLength) : text;
    await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    // Select-all and overwrite, then one character at a time.
    await engine.typeText("");
    for (let i = 1; i <= wanted.length; i++) {
      await engine.wait(KEY_MS, signal);
      if (!(await engine.typeText(wanted.slice(0, i)))) throw new UiFlowError("the text prompt closed while typing");
    }
    await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    await beforeConfirm?.();
    await this.click("text_input", undefined, "ok", signal);
    await this.need("the text prompt closing", async () => (await engine.uiState())?.textInput === null, signal);
  }

  /** Finds a list row, scrolling it into view, and clicks it. */
  async clickListRow(params: MotorLocateParams, signal: AbortSignal): Promise<MotorListItem> {
    const { engine } = this;
    const item = await engine.locate({ ...params, scroll: true });
    if (!item || item.index < 0) throw new UiFlowError(`the ${params.kind} list does not show that entry`);
    // Scrolling takes a frame to settle.
    const shown = await this.need(
      "the list entry scrolling into view",
      async () => {
        const again = await engine.locate(params);
        return again && again.visible && hasRect(again) ? again : null;
      },
      signal,
    );
    if (!hasRect(shown)) throw new UiFlowError("list entry is not on screen");
    await engine.moveCursor(centre(shown), { targetWidth: shown.bottom - shown.top + 1 }, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
    return shown;
  }

  /** Drags an open window by its title bar to the left-edge dock. */
  parkWindow(kind: MotorWindowKind, number: number | undefined, signal: AbortSignal): Promise<void> {
    return this.sight.parkWindow(kind, number, signal);
  }

  /**
   * Resolves a screen pixel near `point` where a world click lands on what
   * `accept` wants: moves or closes covering windows, rotates the view past
   * terrain/buildings, and toggles see-through options when needed.
   */
  async findInWorld(
    point: WorldXYZ,
    accept: (picked: NonNullable<Awaited<ReturnType<MotorEngine["pick"]>>>) => boolean,
    signal: AbortSignal,
    options: { entities?: boolean; reach?: number; strict?: boolean; keepOpen?: ReadonlySet<MotorWindowKind> } = {},
  ): Promise<ScreenXY | null> {
    try {
      const res = await this.sight.sight(point, signal, {
        accept,
        entities: options.entities,
        reach: options.reach ?? 24,
        strict: options.strict ?? false,
        keepOpen: options.keepOpen,
      });
      return res.clear ? res.at : null;
    } catch (err) {
      if (err instanceof UiFlowError) return null;
      throw err;
    }
  }

  /** Resolves occlusion/visibility around `point` and clicks it when clear. */
  async clickWorld(point: WorldXYZ, signal: AbortSignal, options: WorldSightOptions = {}): Promise<ScreenXY | null> {
    const res = await this.sight.sight(point, signal, options);
    if (!res.clear) return null;
    await this.clickAt(res.at, signal);
    return res.at;
  }

  /** Clicks a spot of the main view with the plain pointer. */
  async clickAt(spot: ScreenXY, signal: AbortSignal): Promise<void> {
    await this.engine.moveCursor(spot, { cursor: "arrow", targetWidth: 16 }, signal);
    await this.engine.wait(MOTOR_TIMING.hoverMaxMs, signal);
    await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await this.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
  }

  /** Closes one window by its X, after a moment to read it. */
  async close(kind: MotorWindowKind, number: number | undefined, signal?: AbortSignal): Promise<void> {
    this.forget(kind, number);
    await this.choreographer.closeWindow(kind, number, signal);
  }

  /**
   * Restores any see-through view options enabled during the scene, closes
   * everything the flows opened (newest first), and gives the mouse back.
   */
  async settle(signal?: AbortSignal): Promise<void> {
    if (!this.engine.canCapture) return;
    try {
      if ((this.opened.length > 0 || this.sight.hasActiveSeeThrough) && this.engine.animating && !signal?.aborted) {
        await this.engine.capture(true);
        if (this.sight.hasActiveSeeThrough) {
          await this.sight.restoreSeeThrough(signal);
        }
        for (const w of [...this.opened].reverse()) {
          await this.close(w.kind, w.number, signal);
        }
      }
    } catch {
      // Aborted or the game stopped answering; the direct close below still runs.
    } finally {
      await this.dropEverything();
    }
  }

  /** Closes what is left without ceremony. Safe at any time, including after an abort. */
  async dropEverything(): Promise<void> {
    const left = this.opened.splice(0).reverse();
    this.sight.resetBudget();
    try {
      if (this.sight.hasActiveSeeThrough && this.engine.animating) {
        await this.engine.capture(true).catch(() => false);
        await this.sight.restoreSeeThrough().catch(() => {});
      }
      for (const kind of OPERATOR_WINDOWS) {
        if (await this.engine.inspectWindow(kind)) await this.engine.closeWindow(kind);
      }
      for (const w of left) {
        if (await this.engine.inspectWindow(w.kind, w.number)) await this.engine.closeWindow(w.kind, w.number);
      }
    } catch {
      // The link is going away; the game drops the capture by itself.
    }
    await this.engine.capture(false).catch(() => false);
  }
}

export { num as finiteNumber };

/** A planned action carried out by clicking, or null when it was left to a direct action. */
export type FlowOutcome = EngineActionResult | null;

export type ActionFlow = (call: EngineActionCall, signal: AbortSignal) => Promise<FlowOutcome>;
