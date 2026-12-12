import {
  tileKey,
  worldToTile,
  type MotorListItem,
  type MotorPickResult,
  type MotorSeeThrough,
  type MotorWindowKind,
  type ScreenXY,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import { distance, MOTOR_TIMING, panDurationMs } from "./trajectories.ts";

/** Real milliseconds the game is given to react to a click (view menu, rotation). */
const REACT_MS = 2500;
/** Default view-turn budget before falling back to see-through options. */
const DEFAULT_MAX_TURNS = 4;

/** Left-edge dock where open tool/construction windows stay out of the park center. */
export const WINDOW_HOME: ScreenXY = { x: 2, y: 30 };

/** Tool/utility windows that flows keep open across steps and move aside rather than closing. */
export const DEFAULT_KEEP_OPEN: ReadonlySet<MotorWindowKind> = new Set<MotorWindowKind>([
  "top_toolbar",
  "dropdown",
  "track_place",
  "ride_construction",
  "footpath",
  "land",
  "water",
  "clear_scenery",
  "scenery",
  "guest",
]);

/** Things that stand on a tile and hide what is behind them. */
export const SOLID_TYPES: ReadonlySet<string> = new Set([
  "ride",
  "park_entrance",
  "scenery",
  "wall",
  "large_scenery",
  "banner",
  "path_addition",
]);

/** Smaller scenery items where view rotation rarely helps; prefer see-through first. */
export const SMALL_TYPES: ReadonlySet<string> = new Set(["scenery", "wall", "banner", "path_addition"]);

/** Which View menu see-through options hide each kind of blocker, best guess first. */
export const SEE_THROUGH_FOR: Record<string, readonly MotorSeeThrough[]> = {
  ride: ["rides", "supports"],
  park_entrance: ["rides"],
  scenery: ["vegetation", "scenery"],
  wall: ["scenery", "vegetation"],
  large_scenery: ["scenery", "vegetation"],
  banner: ["paths"],
  path_addition: ["paths"],
  footpath: ["paths"],
};

/** Thrown inside a gesture when the game's windows cannot reach what the flow needs. */
export class UiFlowError extends Error {}

export interface WorldSightConfig {
  keepOpen?: ReadonlySet<MotorWindowKind>;
  ownTiles?: ReadonlySet<string>;
  maxTurns?: number;
}

export interface WorldAimOptions {
  keepOpen?: ReadonlySet<MotorWindowKind>;
}

export interface WorldSightOptions {
  /** Require the pixel under the cursor to belong to the target tile itself (`terrain` / hills count as blockers). */
  strict?: boolean;
  /** Optional predicate on the picked world element (e.g. footpath vs entity). */
  accept?: (picked: MotorPickResult) => boolean;
  /** Ask `motor_pick` to resolve entities (guests, staff) too. */
  entities?: boolean;
  /** Screen radius (px) to search around the target tile centre when the exact centre is obstructed. */
  reach?: number;
  keepOpen?: ReadonlySet<MotorWindowKind>;
  ownTiles?: ReadonlySet<string>;
}

function pieceKey(x: number, y: number): string {
  return tileKey(worldToTile(x), worldToTile(y));
}

function ringOffsets(reach: number): ScreenXY[] {
  const offsets: ScreenXY[] = [{ x: 0, y: 0 }];
  if (reach <= 0) return offsets;
  for (const r of [reach / 3, (reach * 2) / 3, reach]) {
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      offsets.push({ x: Math.round(dx * r), y: Math.round(dy * r) });
    }
  }
  return offsets;
}

/**
 * Shared screen-occlusion & visibility resolver for any motorized world click
 * or drag: moves/closes covering windows, rotates past hills or buildings, and
 * toggles View-menu see-through options (remembering them so `restoreSeeThrough`
 * puts the view back when finished).
 */
export class WorldSight {
  private readonly engine: MotorEngine;
  private readonly choreographer: Choreographer;
  private readonly keepOpen: ReadonlySet<MotorWindowKind>;
  private readonly ownTiles: ReadonlySet<string>;
  private readonly maxTurns: number;
  private turns = 0;
  private readonly seeThrough: MotorSeeThrough[] = [];

  constructor(engine: MotorEngine, choreographer: Choreographer, config: WorldSightConfig = {}) {
    this.engine = engine;
    this.choreographer = choreographer;
    this.keepOpen = config.keepOpen ?? DEFAULT_KEEP_OPEN;
    this.ownTiles = config.ownTiles ?? new Set();
    this.maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;
  }

  get hasActiveSeeThrough(): boolean {
    return this.seeThrough.length > 0;
  }

  resetBudget(): void {
    this.turns = 0;
  }

  /** Drags a window by its title bar to `WINDOW_HOME` on the left edge. */
  async parkWindow(kind: MotorWindowKind, number: number | undefined, signal: AbortSignal): Promise<void> {
    const w = await this.engine.inspectWindow(kind, number);
    if (!w) return;
    await this.dragWindowTo(w, WINDOW_HOME, signal);
  }

  /**
   * Drags an open window by its title bar to a corner that does not cover `avoid`.
   * Returns true if the window moved to an unobstructed spot.
   */
  async moveWindowAside(
    kind: MotorWindowKind,
    number: number | undefined,
    avoid: ScreenXY,
    signal: AbortSignal,
  ): Promise<boolean> {
    const w = await this.engine.inspectWindow(kind, number);
    if (!w) return false;
    const screen = (await this.engine.worldToScreen([{ x: 0, y: 0, z: 0 }]))?.screen ?? {
      width: 1200,
      height: 800,
    };
    const margin = 12;
    const candidates: ScreenXY[] = [
      { x: WINDOW_HOME.x, y: WINDOW_HOME.y },
      { x: Math.max(WINDOW_HOME.x, screen.width - w.width - 6), y: WINDOW_HOME.y },
      { x: WINDOW_HOME.x, y: Math.max(WINDOW_HOME.y, screen.height - w.height - 32) },
    ];
    const clearCandidates = candidates.filter(
      (c) =>
        (Math.abs(c.x - w.x) > 8 || Math.abs(c.y - w.y) > 8) &&
        (avoid.x < c.x - margin ||
          avoid.x > c.x + w.width + margin ||
          avoid.y < c.y - margin ||
          avoid.y > c.y + w.height + margin),
    );
    const best = clearCandidates.sort(
      (a, b) =>
        distance({ x: b.x + w.width / 2, y: b.y + w.height / 2 }, avoid) -
        distance({ x: a.x + w.width / 2, y: a.y + w.height / 2 }, avoid),
    )[0];
    if (!best) return false;
    await this.dragWindowTo(w, best, signal);
    return true;
  }

  private async dragWindowTo(
    w: { x: number; y: number; width: number },
    dest: ScreenXY,
    signal: AbortSignal,
  ): Promise<void> {
    const dx = dest.x - w.x;
    const dy = dest.y - w.y;
    if (Math.abs(dx) <= 8 && Math.abs(dy) <= 8) return;
    const grab = { x: w.x + Math.round(w.width / 2), y: w.y + 7 };
    await this.engine.moveCursor(grab, { targetWidth: 12 }, signal);
    await this.engine.cursorAction("press", {}, signal);
    try {
      await this.engine.moveCursor({ x: grab.x + dx, y: grab.y + dy }, { targetWidth: 40 }, signal);
    } finally {
      await this.engine.cursorAction("release", {}).catch(() => {});
    }
    await this.engine.wait(MOTOR_TIMING.releaseMs, signal);
  }

  /** Returns a screen coordinate for `point` that is not covered by any window. */
  async aim(point: WorldXYZ, signal: AbortSignal, options: WorldAimOptions = {}): Promise<ScreenXY> {
    const keepOpen = options.keepOpen ?? this.keepOpen;
    let at = await this.choreographer.frameWorld(point, signal);
    let cover = "a window";
    let nudged = false;
    const movedWindows = new Set<string>();

    for (let attempt = 0; at && attempt < 6; attempt++) {
      const seen = await this.engine.pick(at);
      if (!seen || seen.overWorld) return { x: at.x, y: at.y };
      cover = seen.window ?? "another window";
      if (seen.window === "error") {
        await this.engine.wait(600, signal);
        continue;
      }
      if (seen.window && !keepOpen.has(seen.window)) {
        if (!(await this.choreographer.clickWidget(seen.window, seen.windowNumber, "close", {}, signal))) break;
        await this.engine.wait(MOTOR_TIMING.releaseMs, signal);
        continue;
      }
      if (!seen.window && !nudged) {
        nudged = true;
        await this.engine.moveCursor(at, { targetWidth: 32 }, signal);
        await this.engine.wait(MOTOR_TIMING.releaseMs, signal);
        continue;
      }
      if (seen.window && seen.window !== "top_toolbar" && seen.window !== "dropdown") {
        const winId = `${seen.window}:${seen.windowNumber ?? ""}`;
        if (!movedWindows.has(winId)) {
          movedWindows.add(winId);
          if (await this.moveWindowAside(seen.window, seen.windowNumber, at, signal)) {
            continue;
          }
        }
      }
      const screen = (await this.engine.worldToScreen([point]))?.screen;
      const centre = screen ? { x: screen.width / 2, y: screen.height / 2 } : at;
      if (distance(at, centre) < 4) break;
      await this.engine.pan(point, panDurationMs(distance(at, centre), this.engine.speed), signal);
      at = (await this.engine.worldToScreen([point]))?.points[0] ?? null;
    }
    throw new UiFlowError(at ? `spot is covered by ${cover.replace(/_/g, " ")}` : "spot cannot be brought on screen");
  }

  /**
   * Resolves a clickable world screen pixel for `point`: ensures no window
   * covers it, then turns the camera or enables see-through options if solid
   * scenery/rides/hills stand in the way.
   */
  async sight(
    point: WorldXYZ,
    signal: AbortSignal,
    options: WorldSightOptions = {},
  ): Promise<{ at: ScreenXY; clear: boolean }> {
    const keepOpen = options.keepOpen ?? this.keepOpen;
    const ownTiles = options.ownTiles ?? this.ownTiles;
    const strict = options.strict ?? false;
    const offsets = ringOffsets(options.reach ?? 0);
    const pickOpts = options.entities ? { entities: true } : {};

    let at = await this.aim(point, signal, { keepOpen });
    let turnsHere = 0;

    for (let attempt = 0; attempt < 8; attempt++) {
      let centerPick: MotorPickResult | null = null;
      for (let i = 0; i < offsets.length; i++) {
        const spot = { x: at.x + offsets[i]!.x, y: at.y + offsets[i]!.y };
        const picked = await this.engine.pick(spot, pickOpts);
        if (i === 0) centerPick = picked;
        if (!picked) {
          if (!options.accept && !strict) return { at: spot, clear: true };
          continue;
        }
        if (!picked.overWorld) continue;
        const blocker = this.blockerOf(picked, point, strict, ownTiles);
        if (blocker) continue;
        if (!options.accept || options.accept(picked)) {
          return { at: spot, clear: true };
        }
      }

      if (centerPick && !centerPick.overWorld) {
        at = await this.aim(point, signal, { keepOpen });
        continue;
      }

      const explicitBlocker = centerPick ? this.blockerOf(centerPick, point, strict, ownTiles) : null;
      const blocker =
        explicitBlocker ??
        (centerPick && options.accept && !options.accept(centerPick) && (centerPick.type === "terrain" || SEE_THROUGH_FOR[centerPick.type])
          ? centerPick.type
          : null);
      if (!blocker) break;

      const turnable = !SMALL_TYPES.has(blocker);
      if (turnable && turnsHere < 3 && this.turns < this.maxTurns && (await this.turnView(signal))) {
        turnsHere++;
        this.turns++;
        at = await this.aim(point, signal, { keepOpen });
        continue;
      }

      const shown = (await this.engine.uiState())?.seeThrough ?? {};
      const option = (SEE_THROUGH_FOR[blocker] ?? []).find((o) => !shown[o]);
      if (option && (await this.setSeeThrough(option, true, signal))) {
        at = await this.aim(point, signal, { keepOpen });
        continue;
      }

      if (turnsHere < 3 && this.turns < this.maxTurns && (await this.turnView(signal))) {
        turnsHere++;
        this.turns++;
        at = await this.aim(point, signal, { keepOpen });
        continue;
      }
      break;
    }
    return { at, clear: false };
  }

  private blockerOf(
    seen: MotorPickResult,
    point: WorldXYZ,
    strict: boolean,
    ownTiles: ReadonlySet<string>,
  ): string | null {
    if (seen.ghost) return null;
    const key = seen.x === undefined || seen.y === undefined ? null : pieceKey(seen.x, seen.y);
    const here = key !== null && key === pieceKey(point.x, point.y);
    if (SOLID_TYPES.has(seen.type)) {
      if (here) return null;
      if (seen.type !== "ride" && key !== null && ownTiles.has(key)) return null;
      return seen.type;
    }
    return strict && !here ? "terrain" : null;
  }

  /** One click on the toolbar's rotate button. */
  async turnView(signal: AbortSignal): Promise<boolean> {
    const before = (await this.engine.uiState())?.rotation;
    if (before === undefined) return false;
    if (!(await this.choreographer.clickWidget("top_toolbar", undefined, "rotate_clockwise", {}, signal))) {
      return false;
    }
    const turned = await this.engine.waitFor(
      async () => {
        const now = (await this.engine.uiState())?.rotation;
        return now !== undefined && now !== before ? true : null;
      },
      REACT_MS,
      signal,
    );
    return turned === true;
  }

  /** Ticks or unticks a see-through option in the toolbar's view menu. */
  async setSeeThrough(option: MotorSeeThrough, on: boolean, signal: AbortSignal): Promise<boolean> {
    const { engine, choreographer } = this;
    const isOn = async (): Promise<boolean> => (await engine.uiState())?.seeThrough[option] === true;
    const forget = (): void => {
      const index = this.seeThrough.indexOf(option);
      if (!on && index >= 0) this.seeThrough.splice(index, 1);
    };
    if ((await isOn()) === on) {
      forget();
      return true;
    }
    if (!(await choreographer.hoverWidget("top_toolbar", undefined, "view_menu", signal))) return false;
    await engine.cursorAction("press", {}, signal);
    try {
      const open = await engine.waitFor(async () => (await engine.uiState())?.dropdown ?? null, REACT_MS, signal);
      const entry = open ? await engine.locate({ kind: "dropdown", viewOption: option }) : null;
      if (!entry) return false;
      await this.hoverItem(entry, signal);
      await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    } finally {
      await engine.cursorAction("release", {}).catch(() => {});
    }
    const done = await engine.waitFor(async () => ((await isOn()) === on ? true : null), REACT_MS, signal);
    if (done !== true) return false;
    if (on && this.seeThrough.indexOf(option) < 0) this.seeThrough.push(option);
    forget();
    return true;
  }

  /** Unticks every see-through option this resolver enabled during the current task. */
  async restoreSeeThrough(signal?: AbortSignal): Promise<void> {
    if (this.seeThrough.length === 0) return;
    const ac = signal ? null : new AbortController();
    const s = signal ?? ac!.signal;
    for (const option of this.seeThrough.splice(0)) {
      await this.setSeeThrough(option, false, s).catch(() => false);
    }
  }

  private async hoverItem(item: MotorListItem, signal: AbortSignal): Promise<void> {
    if (
      !item.visible ||
      item.left === undefined ||
      item.top === undefined ||
      item.right === undefined ||
      item.bottom === undefined
    ) {
      throw new UiFlowError("list entry is not on screen");
    }
    await this.engine.moveCursor(
      {
        x: Math.round((item.left + item.right) / 2),
        y: Math.round((item.top + item.bottom) / 2),
      },
      { targetWidth: Math.min(item.right - item.left, item.bottom - item.top) + 1 },
      signal,
    );
  }
}
