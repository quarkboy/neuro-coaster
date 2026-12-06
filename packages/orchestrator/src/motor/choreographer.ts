import type {
  MotorCursor,
  MotorWidgetInfo,
  MotorWindowInfo,
  MotorWindowKind,
  ScreenXY,
  WorldXYZ,
} from "@neuro-coaster/protocol";
import type { MotorEngine } from "./engine.ts";
import { distance, hoverDwellMs, MOTOR_TIMING, panDurationMs, type Rng } from "./trajectories.ts";

/** Share of each screen edge the cursor should not have to work in; the camera moves first. */
export const FRAME_MARGIN = 0.18;

export interface ClickOptions {
  /**
   * Skip the hover and release pauses. For runs of clicks that belong to one
   * gesture, such as laying a track piece by piece.
   */
  quick?: boolean;
}

export interface WidgetClickOptions {
  /** Run the window's own click handlers too, with whatever game action is behind them. */
  activate?: boolean;
}

/**
 * Gestures built from `MotorEngine` steps: click a spot in the world, click a
 * widget, open and close a window. Each is meant to run inside one
 * `engine.run()` task and takes that task's signal.
 *
 * When the engine is not animating every gesture still performs its effect
 * (a window is opened or closed) but skips the motion and the waiting.
 */
export class Choreographer {
  private readonly engine: MotorEngine;
  private readonly rng: Rng;

  constructor(engine: MotorEngine, rng: Rng = Math.random) {
    this.engine = engine;
    this.rng = rng;
  }

  /**
   * Makes sure a world position is comfortably on screen, panning if it is
   * off screen or inside the outer margin. Returns where it then is, or null
   * without a motor.
   */
  async frameWorld(point: WorldXYZ, signal?: AbortSignal): Promise<ScreenXY | null> {
    const first = await this.engine.worldToScreen([point]);
    const at = first?.points[0];
    if (!first || !at) return null;
    if (at.visible && insideMargin(at, first.screen)) {
      return { x: at.x, y: at.y };
    }

    const centre = { x: first.screen.width / 2, y: first.screen.height / 2 };
    await this.engine.pan(point, panDurationMs(distance(at, centre), this.engine.speed), signal);
    const second = await this.engine.worldToScreen([point]);
    const now = second?.points[0];
    return now ? { x: now.x, y: now.y } : null;
  }

  /** Moves to a world position and clicks it with the given tool cursor. */
  async clickWorld(point: WorldXYZ, cursor: MotorCursor, options: ClickOptions = {}, signal?: AbortSignal): Promise<void> {
    const target = await this.frameWorld(point, signal);
    if (!target) return;
    if (options.quick) {
      await this.engine.moveCursor(target, { cursor, targetWidth: 32, then: "click", holdMs: MOTOR_TIMING.quickPressMs }, signal);
      await this.engine.wait(MOTOR_TIMING.quickPressMs, signal);
      return;
    }
    await this.engine.moveCursor(target, { cursor, targetWidth: 32 }, signal);
    await this.dwell(signal);
    await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await this.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
  }

  /** Moves to a world position and rests there without clicking. */
  async hoverWorld(point: WorldXYZ, cursor: MotorCursor, signal?: AbortSignal): Promise<void> {
    const target = await this.frameWorld(point, signal);
    if (target) {
      await this.engine.moveCursor(target, { cursor, targetWidth: 32 }, signal);
    }
  }

  /**
   * Moves to a named widget of an open window and clicks it. Returns false,
   * without moving, when the widget cannot be clicked right now.
   */
  async clickWidget(kind: MotorWindowKind, number: number | undefined, key: string, options: WidgetClickOptions = {}, signal?: AbortSignal): Promise<boolean> {
    if (!(await this.hoverWidget(kind, number, key, signal))) return false;
    if (this.engine.captured) {
      // The cursor is the game's pointer: this is a real click, handled by the window itself.
      await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
      await this.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
      return true;
    }
    // The widget plays the click sound, so the cursor press stays silent.
    await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs, sound: false }, signal);
    const clicked = await this.engine.pressWidget({
      kind,
      ...(number !== undefined ? { number } : {}),
      key,
      activate: options.activate === true,
      holdMs: MOTOR_TIMING.pressMs,
    });
    await this.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
    return clicked;
  }

  /**
   * Moves to a named widget of an open window and rests on it for a moment.
   * Returns false, without moving, when the widget cannot be clicked right now.
   */
  async hoverWidget(kind: MotorWindowKind, number: number | undefined, key: string, signal?: AbortSignal): Promise<boolean> {
    const info = await this.engine.inspectWindow(kind, number);
    const widget = info?.widgets?.[key];
    if (!widget || !isClickable(widget)) return false;

    const width = widget.right - widget.left + 1;
    const height = widget.bottom - widget.top + 1;
    await this.engine.moveCursor(
      { x: Math.round((widget.left + widget.right) / 2), y: Math.round((widget.top + widget.bottom) / 2) },
      { cursor: "arrow", targetWidth: Math.min(width, height) },
      signal,
    );
    await this.dwell(signal);
    return true;
  }

  /** Clicks a top toolbar button for show; what it would open is opened by the caller. */
  clickToolbar(key: string, signal?: AbortSignal): Promise<boolean> {
    return this.clickWidget("top_toolbar", undefined, key, {}, signal);
  }

  /** Opens a window (or brings it forward), optionally on a given page. */
  openWindow(kind: MotorWindowKind, options: { id?: number; tab?: number } = {}): Promise<MotorWindowInfo | null> {
    return this.engine.openWindow({ kind, ...options });
  }

  /** Reads the window for a moment, then clicks its X. Falls back to closing it directly. */
  async closeWindow(kind: MotorWindowKind, number?: number, signal?: AbortSignal): Promise<void> {
    if (!(await this.engine.inspectWindow(kind, number))) return;
    try {
      await this.engine.wait(MOTOR_TIMING.readPauseMs, signal);
      await this.clickWidget(kind, number, "close", { activate: true }, signal);
    } finally {
      // Also reached when aborted: a scripted window must not be left behind.
      if (await this.engine.inspectWindow(kind, number).catch(() => null)) {
        await this.engine.closeWindow(kind, number).catch(() => false);
      }
    }
  }

  private dwell(signal?: AbortSignal): Promise<void> {
    // Asked for at speed 1: engine.wait applies the live speed.
    return this.engine.wait(hoverDwellMs(1, this.rng), signal);
  }
}

type ClickableWidget = MotorWidgetInfo & { left: number; top: number; right: number; bottom: number };

function isClickable(widget: MotorWidgetInfo): widget is ClickableWidget {
  return (
    widget.onPage &&
    widget.isVisible === true &&
    widget.isDisabled !== true &&
    widget.left !== undefined &&
    widget.top !== undefined &&
    widget.right !== undefined &&
    widget.bottom !== undefined
  );
}

function insideMargin(point: ScreenXY, screen: { width: number; height: number }): boolean {
  return (
    point.x >= screen.width * FRAME_MARGIN &&
    point.x <= screen.width * (1 - FRAME_MARGIN) &&
    point.y >= screen.height * FRAME_MARGIN &&
    point.y <= screen.height * (1 - FRAME_MARGIN)
  );
}
