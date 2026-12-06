import {
  decodeMapTiles,
  FootpathConstructFlag,
  RideModifyType,
  TILE_SIZE,
  tileKey,
  worldToTile,
  type EngineActionCall,
  type EngineActionResult,
  type MotorActionEntry,
  type MotorListItem,
  type MotorSeeThrough,
  type MotorUiState,
  type MotorWindowKind,
  type ScreenXY,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildPlan, BuildStep } from "../solver/build-plan.ts";
import type { BuildStepContext, StagedBuild } from "../stage/stage.ts";
import type { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import { distance, MOTOR_TIMING, panDurationMs } from "./trajectories.ts";

/**
 * Real milliseconds the game is given to react to a click. Generous: the New
 * Ride window alone waits eight ticks before acting on a choice.
 */
const REACT_MS = 2500;
/** A placement click either shows up in the action log within this, or did nothing. */
const PLACE_MS = 1200;
/** A whole track design is one action, but a long one. */
const DESIGN_PLACE_MS = 5000;

/** Where a construction window is dragged to when the game opened it over the site. */
const WINDOW_HOME: ScreenXY = { x: 2, y: 30 };

/** Unit steps of the four directions, as the game orders them. */
const DIRECTION_DELTA: ReadonlyArray<{ x: number; y: number }> = [
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 1, y: 0 },
  { x: 0, y: -1 },
];

/** Windows a build may leave behind, innermost first. */
const BUILD_WINDOWS: readonly MotorWindowKind[] = [
  "dropdown",
  "track_place",
  "track_list",
  "construct_ride",
  "ride_construction",
  "footpath",
];

/** Windows that are part of the build and are never closed for being in the way. */
const KEEP_OPEN: ReadonlySet<MotorWindowKind> = new Set<MotorWindowKind>([
  "top_toolbar",
  "track_place",
  "ride_construction",
  "footpath",
  "dropdown",
]);

/** How long the game gets to show its preview of a path piece where the plan wants it. */
const GHOST_MS = 900;
/** View turns one build may spend getting things out of the way before it switches to see-through. */
const MAX_TURNS = 4;
/** One step of path height: what a sloped piece climbs. */
const PATH_STEP = 16;

/** The direction buttons of the Footpaths window, in screen order. */
const DIRECTION_KEYS = ["direction_nw", "direction_ne", "direction_sw", "direction_se"] as const;
/** Its slope buttons, indexed by the game's own numbering: level, up, down. */
const PITCH_KEYS = ["level", "slope_up", "slope_down"] as const;

/** Things that stand on a tile and hide what is behind them. */
const SOLID_TYPES: ReadonlySet<string> = new Set([
  "ride",
  "park_entrance",
  "scenery",
  "wall",
  "large_scenery",
  "banner",
  "path_addition",
]);

/** The ones a turn of the view seldom gets rid of. */
const SMALL_TYPES: ReadonlySet<string> = new Set(["scenery", "wall", "banner", "path_addition"]);

/** Which see-through options take each kind of thing out of the way, best guess first. */
const SEE_THROUGH_FOR: Record<string, readonly MotorSeeThrough[]> = {
  ride: ["rides"],
  park_entrance: ["rides"],
  scenery: ["vegetation", "scenery"],
  wall: ["scenery", "vegetation"],
  large_scenery: ["scenery", "vegetation"],
  banner: ["paths"],
  path_addition: ["paths"],
};

/** One piece of footpath: its tile in world units, base height, and 0 for flat or 4 + the direction it rises in. */
export interface PathPiece {
  x: number;
  y: number;
  z: number;
  slope: number;
}

/** Where piece-by-piece building can pick up: an existing piece, the way out of it, and the height there. */
interface PathStart {
  piece: PathPiece;
  direction: number;
  height: number;
}

function pieceKey(x: number, y: number): string {
  return tileKey(worldToTile(x), worldToTile(y));
}

/** Height at which a piece is left in a direction, or null where a sloped piece has no way out. */
export function exitHeight(piece: PathPiece, direction: number): number | null {
  if (piece.slope === 0) return piece.z;
  const rises = piece.slope & 3;
  if (rises === direction) return piece.z + PATH_STEP;
  if (rises === ((direction + 2) & 3)) return piece.z;
  return null;
}

/**
 * The slope button that makes `target` the next piece when continuing from
 * `height` in `direction`: 0 level, 1 up, 2 down. Null when it cannot be.
 */
export function pitchFor(target: PathPiece, direction: number, height: number): number | null {
  if (target.slope === 0) return target.z === height ? 0 : null;
  if (target.slope === (4 | direction)) return target.z === height ? 1 : null;
  if (target.slope === (4 | ((direction + 2) & 3))) return target.z === height - PATH_STEP ? 2 : null;
  return null;
}

/** Thrown inside a gesture when the game's windows are not doing what the plan needs. */
class UiFlowError extends Error {}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function tileCentre(x: number, y: number, z: number): WorldXYZ {
  return { x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z };
}

function sameSpot(entry: MotorActionEntry, call: EngineActionCall, keys: readonly string[]): boolean {
  return keys.every((key) => num(entry.args[key]) === num(call.args[key]));
}

function okResult(cost: number): EngineActionResult {
  return { ok: true, error: 0, cost };
}

/**
 * One build carried out through the game's own windows, the way a player
 * would: New Ride on the toolbar, the ride picked from its list, a design
 * picked from the track list, the preview moved over the site, rotated and
 * clicked into place, then the entrance, the exit and the paths with their
 * own tools.
 *
 * Every click is a real click (pointer capture), so what gets built is
 * decided by the game. Each one is therefore checked against the action log:
 * a click that built exactly the planned thing completes the step, and one
 * that did nothing hands the step back to the caller, who runs the planned
 * action directly. The plan stays the single source of truth either way.
 */
export class UiBuild implements StagedBuild {
  rideId: number | undefined;
  cost = 0;
  readonly done = new Set<number>();

  private readonly engine: MotorEngine;
  private readonly choreographer: Choreographer;
  private readonly client: IpcClient;
  private readonly plan: BuildPlan;
  private readonly note: (message: string) => void;
  /** Set once the windows stopped cooperating; the rest of the build goes by direct action. */
  private abandoned = false;
  /** Path pieces laid so far, by tile. */
  private readonly laid = new Map<string, PathPiece>();
  /** Tiles the plan builds on; what stands there is the build's own business, not an obstacle. */
  private readonly ownTiles: ReadonlySet<string>;
  /** View turns spent on getting obstacles out of the way. */
  private turns = 0;
  /** See-through options this build switched on, to switch off again. */
  private readonly seeThrough: MotorSeeThrough[] = [];
  /** Path pieces that needed the pinned height because the path tools alone could not place them. */
  private pinnedPieces = 0;

  private constructor(
    engine: MotorEngine,
    choreographer: Choreographer,
    client: IpcClient,
    plan: BuildPlan,
    note: (message: string) => void,
  ) {
    this.note = note;
    this.engine = engine;
    this.choreographer = choreographer;
    this.client = client;
    this.plan = plan;
    this.ownTiles = new Set(plan.footprint.map((t) => tileKey(t.x, t.y)));
  }

  /**
   * Starts a build: for a plan with a ride, opens New Ride and gets as far as
   * the game allows in one go (a track design is placed whole, a flat ride is
   * created and left waiting for its placement click). Returns null when the
   * game cannot be driven this way; nothing has been built then.
   */
  static async begin(
    engine: MotorEngine,
    choreographer: Choreographer,
    client: IpcClient,
    plan: BuildPlan,
    note: (message: string) => void = () => {},
    signal?: AbortSignal,
  ): Promise<UiBuild | null> {
    if (!engine.canCapture || !engine.animating) return null;
    const build = new UiBuild(engine, choreographer, client, plan, note);
    try {
      await engine.run(async (s) => {
        if (!(await engine.capture(true))) throw new UiFlowError("pointer capture refused");
        await build.clearStrayWindows();
        if (plan.ride) {
          await build.frameSite(s);
          await build.pickRide(s);
          if (plan.design) await build.placeDesign(s);
        }
      }, signal);
      return build;
    } catch (err) {
      const stranded = build.rideId;
      await build.end();
      if (!(err instanceof UiFlowError)) throw err;
      note(`"${plan.label}": not built through the game's windows (${err.message}); building it directly.`);
      // A ride the windows created but could not place must not be left behind.
      if (stranded !== undefined) {
        await client
          .executeBatch(
            [
              {
                action: "ridedemolish",
                args: { ride: stranded, modifyType: RideModifyType.DEMOLISH },
              },
            ],
            false,
          )
          .catch(() => {});
      }
      return null;
    }
  }

  async step(index: number, call: EngineActionCall, ctx: BuildStepContext): Promise<EngineActionResult | null> {
    const step = this.plan.steps[index];
    if (this.abandoned || !step || !this.engine.animating) return null;
    try {
      return await this.engine.run(async (s) => {
        await this.engine.capture(true);
        if (step.kind !== "path" && step.kind !== "queue") await this.putAwayPathTool(s);
        switch (step.kind) {
          case "track":
            return await this.placeFlatRide(step, call, s);
          case "entrance":
          case "exit":
            return await this.placeHut(step, call, s);
          case "path":
          case "queue":
            return await this.placePath(step, call, s);
          case "open":
            return await this.openRide(call, s);
          default:
            return null;
        }
      }, ctx.signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`"${this.plan.label}": left the game's windows at the ${step.kind} step (${err.message}); finishing directly.`);
      await this.abandon();
      return null;
    }
  }

  /** Closes whatever the build left open and gives the mouse back. Safe to call twice. */
  async end(): Promise<void> {
    if (!this.engine.canCapture) return;
    if (this.pinnedPieces > 0) {
      this.note(
        `"${this.plan.label}": ${this.pinnedPieces} path piece(s) were out of reach of the path tools and were placed at a pinned height.`,
      );
      this.pinnedPieces = 0;
    }
    if (this.seeThrough.length > 0 && !this.abandoned && this.engine.animating) {
      // Put the view back the way it was found.
      await this.engine
        .run(async (s) => {
          await this.engine.capture(true);
          for (const option of this.seeThrough.splice(0)) await this.setSeeThrough(option, false, s);
        })
        .catch(() => {});
    }
    try {
      await this.engine.setPlacement(null);
      for (const kind of BUILD_WINDOWS) {
        if (await this.engine.inspectWindow(kind)) {
          await this.engine.closeWindow(kind);
        }
      }
      // The game opens a finished ride's window by itself.
      if (this.rideId !== undefined && (await this.engine.inspectWindow("ride", this.rideId))) {
        await this.engine.closeWindow("ride", this.rideId);
      }
    } catch {
      // The link is going away; the game drops the capture by itself.
    }
    await this.engine.capture(false).catch(() => false);
  }

  // --- New Ride ----------------------------------------------------------

  private async clearStrayWindows(): Promise<void> {
    for (const kind of BUILD_WINDOWS) {
      if (await this.engine.inspectWindow(kind)) await this.engine.closeWindow(kind);
    }
  }

  /** Brings the site on screen before any window opens over it. */
  private async frameSite(signal: AbortSignal): Promise<void> {
    const first = this.plan.steps.find((s) => s.kind === "track");
    const x = num(first?.call.args.x);
    const y = num(first?.call.args.y);
    if (x === undefined || y === undefined) return;
    const point = tileCentre(x, y, this.plan.baseZ);
    await this.choreographer.frameWorld(point, signal);
    await this.faceSite(point, signal);
  }

  /**
   * Turns the view when something stands between the camera and the site, so
   * the placement can be watched. The click itself does not depend on it: the
   * tools work on a pinned height and cannot be blocked by what is in front.
   */
  private async faceSite(point: WorldXYZ, signal: AbortSignal): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      const at = (await this.engine.worldToScreen([point]))?.points[0];
      if (!at) return;
      const seen = await this.engine.pick(at);
      // Trees and fences are everywhere and are cleared by the build; only something big is worth a turn.
      if (!seen || (seen.type !== "ride" && seen.type !== "large_scenery")) return;
      // After the fourth turn the view is back where it started.
      if (!(await this.choreographer.clickWidget("top_toolbar", undefined, "rotate_clockwise", {}, signal))) return;
      await this.engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);
      await this.choreographer.frameWorld(point, signal);
    }
  }

  private async pickRide(signal: AbortSignal): Promise<void> {
    const ride = this.plan.ride;
    if (!ride) return;
    const { engine, choreographer } = this;

    if (!(await choreographer.clickWidget("top_toolbar", undefined, "construct_ride", {}, signal))) {
      throw new UiFlowError("New Ride button not clickable");
    }
    await this.need(() => engine.inspectWindow("construct_ride"), "New Ride window", signal);

    const query = {
      kind: "construct_ride" as const,
      rideType: ride.rideType,
      rideObject: ride.rideObject,
    };
    let item = await engine.locate({ ...query, scroll: true });
    if (!item) throw new UiFlowError("ride type unknown to the New Ride window");
    if (item.index < 0) {
      if (!(await choreographer.clickWidget("construct_ride", undefined, `tab_${item.page + 1}`, {}, signal))) {
        throw new UiFlowError("ride category tab not clickable");
      }
      item = await this.need(
        async () => {
          const found = await engine.locate({ ...query, scroll: true });
          return found && found.index >= 0 ? found : null;
        },
        "ride in its category list",
        signal,
      );
    }

    const mark = await engine.actionMark();
    await this.clickItem(item, signal);

    if (this.plan.design) {
      await this.need(() => engine.inspectWindow("track_list"), "track design list", signal);
      return;
    }
    const state = await this.need(
      async () => {
        const ui = await engine.uiState();
        return ui?.construction?.placing ? ui : null;
      },
      "ride construction window",
      signal,
    );
    const created = (await engine.actionsSince(mark)).find((e) => e.action === "ridecreate" && e.ok);
    this.rideId = created?.ride ?? state.construction?.ride;
    this.cost += created?.cost ?? 0;
    if (this.rideId === undefined || this.rideId < 0) throw new UiFlowError("no ride was created");
  }

  // --- Track designs -----------------------------------------------------

  private async placeDesign(signal: AbortSignal): Promise<void> {
    const { engine, choreographer, plan } = this;
    const design = plan.design;
    const firstIndex = plan.steps.findIndex((s) => s.kind === "track");
    const first = plan.steps[firstIndex];
    const x = num(first?.call.args.x);
    const y = num(first?.call.args.y);
    const z = num(first?.call.args.z);
    const direction = num(first?.call.args.direction);
    if (!design || !first || x === undefined || y === undefined || z === undefined || direction === undefined) {
      throw new UiFlowError("plan has no track to anchor the design on");
    }

    // The plan only reserved room for the ride itself.
    if ((await engine.uiState())?.designScenery) {
      await choreographer.clickWidget("track_list", undefined, "toggle_scenery", {}, signal);
      await this.need(async () => (await engine.uiState())?.designScenery === false, "scenery switched off", signal);
    }

    const query = { kind: "track_list" as const, name: design.name };
    const row = await engine.locate({ ...query, scroll: true });
    if (!row || row.index < 0) throw new UiFlowError(`design "${design.name}" is not in the list`);
    await this.hoverItem(row, signal);
    // Hovering a row loads its design; a click before that is refused.
    await this.need(async () => (await engine.locate(query))?.ready === true, "design preview", signal);
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await this.need(async () => (await engine.uiState())?.trackPlace ?? null, "design placement window", signal);

    await engine.setPlacement(z);
    const point = tileCentre(x, y, z);
    await this.hoverWorld(point, signal);
    await this.rotateTo("track_place", direction, (ui) => ui.trackPlace?.direction, signal);
    await this.hoverWorld(point, signal);
    // Let the preview settle where the click will land.
    await engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "trackdesign") ?? null,
      DESIGN_PLACE_MS,
      signal,
    );
    await engine.setPlacement(null);
    if (!placed?.ok) throw new UiFlowError(`the game refused the design: ${placed?.error ?? "no placement happened"}`);

    const entries = await engine.actionsSince(mark);
    // The log also holds rides the game created and dropped while trying heights.
    const rideId = (await engine.uiState())?.currentRide;
    if (rideId === undefined || rideId < 0) throw new UiFlowError("placed design has no ride");
    this.rideId = rideId;
    this.cost += placed.cost;

    // The paths were planned against exact hut positions; a design that landed
    // anywhere else is taken back and built from the plan instead.
    const built = (action: string, call: EngineActionCall, keys: readonly string[]): boolean =>
      entries.some((e) => e.ok && e.action === action && sameSpot(e, call, keys));
    const where = sameSpot(placed, first.call, ["x", "y", "z", "direction"]);
    const huts = plan.steps.filter((s) => s.kind === "entrance" || s.kind === "exit");
    const nestedLogged = entries.some((e) => e.action === "rideentranceexitplace");
    const hutsMatch = !nestedLogged || huts.every((s) => built("rideentranceexitplace", s.call, ["x", "y", "isExit"]));
    if (!where || !hutsMatch) throw new UiFlowError("design was placed differently from the plan");

    plan.steps.forEach((s, i) => {
      if (s.kind === "track" || s.kind === "entrance" || s.kind === "exit") this.done.add(i);
    });
  }

  // --- Flat rides and stalls ---------------------------------------------

  private async placeFlatRide(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const { engine } = this;
    const ui = await engine.uiState();
    if (!ui?.construction?.placing || ui.construction.ride !== this.rideId) return null;
    const x = num(call.args.x);
    const y = num(call.args.y);
    const z = num(call.args.z);
    const direction = num(call.args.direction);
    if (x === undefined || y === undefined || z === undefined || direction === undefined) return null;

    await engine.setPlacement(z);
    const point = tileCentre(x, y, z);
    await this.hoverWorld(point, signal);
    // Stalls turn to face a path while hovering, so the direction is read only now.
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);
    await this.rotateTo("ride_construction", direction, (state) => state.construction?.direction, signal);
    await this.hoverWorld(point, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "trackplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    await engine.setPlacement(null);
    if (!placed) throw new UiFlowError("placement click built nothing");
    if (!sameSpot(placed, call, ["x", "y", "z", "direction"])) {
      return {
        ok: false,
        error: 1,
        cost: 0,
        errorMessage: `${this.plan.label} was placed off its planned site.`,
      };
    }
    void step;
    return okResult(placed.cost);
  }

  private async placeHut(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const { engine, choreographer } = this;
    const kind = step.kind === "exit" ? "exit" : "entrance";
    const ui = await engine.uiState();
    if (!ui?.construction || ui.construction.ride !== this.rideId) return null;
    const x = num(call.args.x);
    const y = num(call.args.y);
    const direction = num(call.args.direction);
    if (x === undefined || y === undefined || direction === undefined) return null;

    if (ui.construction.hut !== kind) {
      if (!(await choreographer.clickWidget("ride_construction", undefined, kind, {}, signal))) return null;
      await this.need(async () => (await engine.uiState())?.construction?.hut === kind, `${kind} tool`, signal);
    }

    // The tool looks for the station from the side of the tile the cursor is
    // on, so aim a little towards the ride.
    const towards = DIRECTION_DELTA[direction & 3] ?? { x: 0, y: 0 };
    const centre = tileCentre(x, y, step.z ?? this.plan.baseZ);
    const point = {
      x: centre.x + towards.x * 8,
      y: centre.y + towards.y * 8,
      z: centre.z,
    };
    await this.hoverWorld(point, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 3, signal);

    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "rideentranceexitplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    if (!placed) {
      const refused = (await engine.actionsSince(mark)).find((e) => e.action === "rideentranceexitplace" && !e.ok);
      throw new UiFlowError(refused?.error ? `the game refused the ${kind}: ${refused.error}` : `${kind} click built nothing`);
    }
    // A hut on the wrong tile is replaced when the caller runs the planned action.
    if (!sameSpot(placed, call, ["x", "y", "direction"])) throw new UiFlowError(`${kind} landed off its planned tile`);
    return okResult(placed.cost);
  }

  /**
   * Opens the ride with the light in its own window, which the game has had
   * open since the ride was completed, and then closes that window.
   */
  private async openRide(call: EngineActionCall, signal: AbortSignal): Promise<EngineActionResult | null> {
    const { engine, choreographer, rideId } = this;
    // Stalls open themselves the moment they are placed.
    if (rideId === undefined || this.plan.kind === "stall") return null;
    await engine.setPlacement(null);
    if (!(await engine.openWindow({ kind: "ride", id: rideId, tab: 0 }))) return null;

    const mark = await engine.actionMark();
    let result: EngineActionResult | null = null;
    if (await choreographer.clickWidget("ride", rideId, "open_light", {}, signal)) {
      const opened = await engine.waitFor(
        async () => (await engine.actionsSince(mark)).find((e) => e.action === "ridesetstatus") ?? null,
        PLACE_MS,
        signal,
      );
      // A refusal is left to the planned action, which reports the reason properly.
      if (opened?.ok && num(opened.args.status) === num(call.args.status)) result = okResult(opened.cost);
    }
    await choreographer.closeWindow("ride", rideId, signal);
    return result;
  }

  // --- Footpaths ---------------------------------------------------------

  /**
   * Lays one piece of path the way a player has to: on the ground with the
   * click-to-place tool, which reads height and slope off the land, and off
   * the ground piece by piece from an existing path, with the window's
   * direction and slope buttons and its Build button. The game's own preview
   * is checked against the plan before every click.
   */
  private async placePath(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const { engine } = this;
    const x = num(call.args.x);
    const y = num(call.args.y);
    const z = num(call.args.z);
    const object = num(call.args.object);
    if (x === undefined || y === undefined || z === undefined || object === undefined) return null;
    const flags = num(call.args.constructFlags) ?? 0;
    const sloped = (num(call.args.slopeType) ?? 0) !== 0;
    const target: PathPiece = { x, y, z, slope: sloped ? 4 | ((num(call.args.slopeDirection) ?? 0) & 3) : 0 };
    void step;

    await this.selectPathType(
      {
        queue: (flags & FootpathConstructFlag.QUEUE) !== 0,
        legacy: (flags & FootpathConstructFlag.LEGACY_PATH_OBJECT) !== 0,
        object,
      },
      signal,
    );
    await engine.setPlacement(null);

    // Already building piece by piece and this is the next piece along: carry on.
    let result = await this.constructPiece(target, call, signal);
    if (result) return result;

    const around = await this.piecesAround(target);
    if (around.nearGround) {
      result = await this.clickPathOnLand(target, call, signal);
      if (result) return result;
    }
    const start = this.findPathStart(target, around.paths);
    if (start && (await this.startPieceByPiece(start, signal))) {
      result = await this.constructPiece(target, call, signal);
      if (result) return result;
    }
    return await this.clickPathPinned(target, call, signal);
  }

  /** Waits for the click's `footpathplace` and checks it is the planned piece. Undefined when nothing was built. */
  private async pathPlaced(
    mark: number,
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const placed = await this.engine.waitFor(
      async () => (await this.engine.actionsSince(mark)).find((e) => e.action === "footpathplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    if (!placed) return undefined;
    if (!sameSpot(placed, call, ["x", "y", "z"])) throw new UiFlowError("path landed off its planned tile");
    this.laid.set(pieceKey(target.x, target.y), target);
    return okResult(placed.cost);
  }

  /** True once the game previews exactly the planned piece. */
  private async previewMatches(target: PathPiece, signal: AbortSignal): Promise<boolean> {
    const shown = await this.engine.waitFor(
      async () => {
        const ghost = (await this.engine.uiState())?.path.ghost;
        return ghost && ghost.x === target.x && ghost.y === target.y && ghost.z === target.z && ghost.slope === target.slope
          ? true
          : null;
      },
      GHOST_MS,
      signal,
    );
    return shown === true;
  }

  /** The path pieces next to a tile, and whether the tile's own piece sits on the ground. */
  private async piecesAround(target: PathPiece): Promise<{ nearGround: boolean; paths: Map<string, PathPiece> }> {
    const paths = new Map<string, PathPiece>();
    let nearGround = true;
    const tx = worldToTile(target.x);
    const ty = worldToTile(target.y);
    try {
      const tiles = decodeMapTiles(await this.client.getMapTiles({ x0: tx - 1, y0: ty - 1, width: 3, height: 3 }));
      for (const tile of tiles) {
        if (tile.x === tx && tile.y === ty) {
          nearGround = target.z >= tile.surfaceZ && target.z <= tile.surfaceZ + 2 * PATH_STEP;
        }
        if (tile.hasPath) {
          paths.set(tileKey(tile.x, tile.y), {
            x: tile.x * TILE_SIZE,
            y: tile.y * TILE_SIZE,
            z: tile.pathZ,
            slope: tile.pathSlopeDir === null ? 0 : 4 | (tile.pathSlopeDir & 3),
          });
        }
      }
    } catch {
      // Without the map, only pieces of this build are known.
    }
    for (const [key, piece] of this.laid) paths.set(key, piece);
    return { nearGround, paths };
  }

  /** A neighbouring piece from which the target is one Build click away. Pieces of this build come first. */
  private findPathStart(target: PathPiece, paths: Map<string, PathPiece>): PathStart | null {
    let found: PathStart | null = null;
    for (let direction = 0; direction < 4; direction++) {
      const delta = DIRECTION_DELTA[direction]!;
      const key = pieceKey(target.x - delta.x * TILE_SIZE, target.y - delta.y * TILE_SIZE);
      const piece = paths.get(key);
      if (!piece) continue;
      const height = exitHeight(piece, direction);
      if (height === null || pitchFor(target, direction, height) === null) continue;
      if (this.laid.has(key)) return { piece, direction, height };
      found ??= { piece, direction, height };
    }
    return found;
  }

  /** The ordinary tool: point at the tile and click, with height and slope read off the land by the game. */
  private async clickPathOnLand(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const { engine, choreographer } = this;
    const onTool = (ui: MotorUiState | null): boolean =>
      ui?.tool?.window === "footpath" && ui.tool.key === "construct_on_land";
    if (!onTool(await engine.uiState())) {
      if (!(await choreographer.clickWidget("footpath", undefined, "construct_on_land", {}, signal))) return undefined;
      if (!(await engine.waitFor(async () => onTool(await engine.uiState()) || null, REACT_MS, signal))) return undefined;
    }
    const point = tileCentre(target.x, target.y, target.slope === 0 ? target.z : target.z + PATH_STEP / 2);
    const { at } = await this.sight(point, true, signal);
    await engine.moveCursor(at, { targetWidth: 32 }, signal);
    // The tool looks through scenery to the land, as it does for a player; what counts is its preview.
    if (!(await this.previewMatches(target, signal))) return undefined;
    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
    return await this.pathPlaced(mark, target, call, signal);
  }

  /** Switches to building piece by piece, starting from an existing piece next to the target. */
  private async startPieceByPiece(start: PathStart, signal: AbortSignal): Promise<boolean> {
    const { engine, choreographer } = this;
    if ((await engine.uiState())?.path.mode !== "bridge_pick") {
      if (!(await choreographer.clickWidget("footpath", undefined, "construct_bridge_or_tunnel", {}, signal))) return false;
      const picking = await engine.waitFor(
        async () => (await engine.uiState())?.path.mode === "bridge_pick" || null,
        REACT_MS,
        signal,
      );
      if (!picking) return false;
    }
    // Click the piece near the edge the path leaves by; the game starts in the direction of the nearest edge.
    const delta = DIRECTION_DELTA[start.direction]!;
    const centre = tileCentre(start.piece.x, start.piece.y, start.height);
    const point = { x: centre.x + delta.x * 10, y: centre.y + delta.y * 10, z: centre.z };
    const { at, clear } = await this.sight(point, true, signal);
    if (!clear) return false;
    await engine.moveCursor(at, { targetWidth: 24 }, signal);
    await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    const from = await engine.waitFor(
      async () => {
        const path = (await engine.uiState())?.path;
        return path?.mode === "bridge" ? (path.from ?? null) : null;
      },
      REACT_MS,
      signal,
    );
    return !!from && from.x === start.piece.x && from.y === start.piece.y && from.z === start.height;
  }

  /**
   * In piece-by-piece mode: sets the direction and slope buttons so the next
   * piece is the target, and clicks Build. Undefined when the window is not in
   * that mode, or the target is not the next piece from where it stands.
   */
  private async constructPiece(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const { engine, choreographer } = this;
    const ui = await engine.uiState();
    const from = ui?.path.mode === "bridge" ? ui.path.from : undefined;
    if (!ui || !from) return undefined;
    let direction = -1;
    for (let d = 0; d < 4; d++) {
      const delta = DIRECTION_DELTA[d]!;
      if (from.x + delta.x * TILE_SIZE === target.x && from.y + delta.y * TILE_SIZE === target.y) direction = d;
    }
    const pitch = direction < 0 ? null : pitchFor(target, direction, from.z);
    if (pitch === null) return undefined;

    if (ui.path.direction !== direction) {
      // The four arrows are laid out as seen on screen, so which one it is depends on the view.
      const key = DIRECTION_KEYS[(direction + ui.rotation) & 3]!;
      if (!(await choreographer.clickWidget("footpath", undefined, key, {}, signal))) return undefined;
      const turned = await engine.waitFor(
        async () => (await engine.uiState())?.path.direction === direction || null,
        REACT_MS,
        signal,
      );
      if (!turned) return undefined;
    }
    if ((await engine.uiState())?.path.slope !== pitch) {
      if (!(await choreographer.clickWidget("footpath", undefined, PITCH_KEYS[pitch]!, {}, signal))) return undefined;
      const set = await engine.waitFor(async () => (await engine.uiState())?.path.slope === pitch || null, REACT_MS, signal);
      if (!set) return undefined;
    }
    if (!(await this.previewMatches(target, signal))) return undefined;

    if (!(await choreographer.hoverWidget("footpath", undefined, "construct", signal))) return undefined;
    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
    return await this.pathPlaced(mark, target, call, signal);
  }

  /**
   * Last resort for a piece the path tools cannot reach by themselves (nothing
   * to continue from, or the spot cannot be brought into view): the ordinary
   * tool with the height and slope pinned from the plan.
   */
  private async clickPathPinned(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const { engine, choreographer } = this;
    const onTool = (ui: MotorUiState | null): boolean =>
      ui?.tool?.window === "footpath" && ui.tool.key === "construct_on_land";
    if (!onTool(await engine.uiState())) {
      await choreographer.clickWidget("footpath", undefined, "construct_on_land", {}, signal);
      await this.need(async () => onTool(await engine.uiState()), "footpath tool", signal);
    }
    await engine.setPlacement(target.z, target.slope);
    try {
      const { at } = await this.sight(tileCentre(target.x, target.y, target.z), false, signal);
      const mark = await engine.actionMark();
      await engine.moveCursor(at, { targetWidth: 32, then: "click", holdMs: MOTOR_TIMING.quickPressMs }, signal);
      // A refusal is left to the planned action, which reports the reason properly.
      const result = (await this.pathPlaced(mark, target, call, signal)) ?? null;
      if (result) this.pinnedPieces++;
      return result;
    } finally {
      await engine.setPlacement(null).catch(() => {});
    }
  }

  /** Closes the footpath window by its X once the paths are laid. */
  private async putAwayPathTool(signal: AbortSignal): Promise<void> {
    if (!(await this.engine.inspectWindow("footpath"))) return;
    await this.engine.setPlacement(null);
    await this.choreographer.clickWidget("footpath", undefined, "close", {}, signal);
    await this.engine.waitFor(async () => (await this.engine.inspectWindow("footpath")) === null, REACT_MS, signal);
  }

  /** Opens the footpath window if need be and chooses the wanted surface in it. */
  private async selectPathType(
    want: { queue: boolean; legacy: boolean; object: number },
    signal: AbortSignal,
  ): Promise<void> {
    const { engine, choreographer } = this;
    if (!(await engine.inspectWindow("footpath"))) {
      if (!(await choreographer.clickWidget("top_toolbar", undefined, "path", {}, signal))) {
        throw new UiFlowError("Footpaths button not clickable");
      }
      await this.need(() => engine.inspectWindow("footpath"), "footpath window", signal);
      // The game puts it wherever there is room, which is often right over the site.
      await this.parkWindow("footpath", signal);
    }

    const selected = (ui: MotorUiState | null): boolean =>
      !!ui &&
      ui.path.queue === want.queue &&
      ui.path.legacy === want.legacy &&
      (want.queue ? ui.path.queueSurface : ui.path.surface) === want.object;
    if (selected(await engine.uiState())) return;

    // The type buttons open a picture menu, and choosing from it is also what
    // switches between footpath and queue. It only stays open while the button
    // is held: press, slide to the entry, let go.
    if (!(await choreographer.hoverWidget("footpath", undefined, want.queue ? "queue_type" : "footpath_type", signal))) {
      throw new UiFlowError("path type button not clickable");
    }
    await engine.cursorAction("press", {}, signal);
    try {
      await this.need(async () => (await engine.uiState())?.dropdown ?? null, "path type menu", signal);
      const entry = await engine.locate({ kind: "dropdown", pathObject: want.object, legacy: want.legacy });
      if (!entry) throw new UiFlowError("path type is not in the menu");
      await this.hoverItem(entry, signal);
      await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    } finally {
      await engine.cursorAction("release", {}).catch(() => {});
    }
    await this.need(async () => selected(await engine.uiState()), "path type selected", signal);
  }

  // --- Shared gestures ---------------------------------------------------

  /** Drags a window by its title bar to the left edge, where the construction windows live. */
  private async parkWindow(kind: MotorWindowKind, signal: AbortSignal): Promise<void> {
    const { engine } = this;
    const w = await engine.inspectWindow(kind);
    if (!w) return;
    const dx = WINDOW_HOME.x - w.x;
    const dy = WINDOW_HOME.y - w.y;
    if (Math.abs(dx) <= 8 && Math.abs(dy) <= 8) return;
    const grab = { x: w.x + Math.round(w.width / 2), y: w.y + 7 };
    await engine.moveCursor(grab, { targetWidth: 12 }, signal);
    await engine.cursorAction("press", {}, signal);
    await engine.moveCursor({ x: grab.x + dx, y: grab.y + dy }, { targetWidth: 40 }, signal);
    await engine.cursorAction("release", {}, signal);
    await engine.wait(MOTOR_TIMING.releaseMs, signal);
  }

  /** Clicks the rotate button of a window until the tool faces the planned way. */
  private async rotateTo(
    kind: MotorWindowKind,
    direction: number,
    read: (ui: MotorUiState) => number | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      const ui = await this.engine.uiState();
      const current = ui ? read(ui) : undefined;
      if (current === undefined) throw new UiFlowError(`${kind} window closed`);
      if (current === (direction & 3)) return;
      if (!(await this.choreographer.clickWidget(kind, undefined, "rotate", {}, signal))) {
        throw new UiFlowError(`${kind} cannot be rotated`);
      }
      await this.need(
        async () => {
          const next = await this.engine.uiState();
          return next !== null && read(next) !== current;
        },
        "rotation",
        signal,
      );
    }
    throw new UiFlowError(`${kind} never reached direction ${direction}`);
  }

  /** A screen point for a world position that a click can actually reach. */
  private async aim(point: WorldXYZ, signal: AbortSignal): Promise<ScreenXY> {
    let at = await this.choreographer.frameWorld(point, signal);
    let cover = "a window";
    let nudged = false;
    for (let attempt = 0; at; attempt++) {
      const seen = await this.engine.pick(at);
      if (!seen || seen.overWorld) return { x: at.x, y: at.y };
      cover = seen.window ?? "another window";
      if (attempt >= 4) break;
      if (seen.window === "error") {
        // The game's own error bubble sits at the cursor and goes away by itself.
        await this.engine.wait(600, signal);
        continue;
      }
      if (seen.window && !KEEP_OPEN.has(seen.window)) {
        // Some other window is in the way (the scenario's objective, a ride someone was looking at): close it.
        if (!(await this.choreographer.clickWidget(seen.window, seen.windowNumber, "close", {}, signal))) break;
        await this.engine.wait(MOTOR_TIMING.releaseMs, signal);
        continue;
      }
      if (!seen.window && !nudged) {
        // Often just the game's hover tooltip, which trails the cursor: going to the spot carries it away.
        nudged = true;
        await this.engine.moveCursor(at, { targetWidth: 32 }, signal);
        await this.engine.wait(MOTOR_TIMING.releaseMs, signal);
        continue;
      }
      // A window that has to stay: centre the view on the spot instead.
      const screen = (await this.engine.worldToScreen([point]))?.screen;
      const centre = screen ? { x: screen.width / 2, y: screen.height / 2 } : at;
      if (distance(at, centre) < 4) break;
      await this.engine.pan(point, panDurationMs(distance(at, centre), this.engine.speed), signal);
      at = (await this.engine.worldToScreen([point]))?.points[0] ?? null;
    }
    throw new UiFlowError(at ? `spot is covered by ${cover.replace(/_/g, " ")}` : "spot cannot be brought on screen");
  }

  private async hoverWorld(point: WorldXYZ, signal: AbortSignal): Promise<void> {
    const { at } = await this.sight(point, false, signal);
    await this.engine.moveCursor(at, { targetWidth: 32 }, signal);
  }

  /**
   * A screen point for a world position that can be seen as well as clicked.
   * When something stands in front of it the view is turned, and when no turn
   * helps the thing in the way is made see-through from the toolbar's view
   * menu, as a player would. `strict` is for clicks that land on the ground or
   * on a path: there the pixel has to show that very tile, so a hill in front
   * counts too. `clear` is false when the spot stayed hidden.
   */
  private async sight(point: WorldXYZ, strict: boolean, signal: AbortSignal): Promise<{ at: ScreenXY; clear: boolean }> {
    let at = await this.aim(point, signal);
    let turnsHere = 0;
    for (let attempt = 0; attempt < 8; attempt++) {
      const blocker = await this.blocker(at, point, strict);
      if (!blocker) return { at, clear: true };
      // Trees and fences tend to be on every side; turning is for the big things, and for hills.
      const turnable = !SMALL_TYPES.has(blocker);
      if (turnable && turnsHere < 3 && this.turns < MAX_TURNS && (await this.turnView(signal))) {
        turnsHere++;
        this.turns++;
        at = await this.aim(point, signal);
        continue;
      }
      const shown = (await this.engine.uiState())?.seeThrough ?? {};
      const option = (SEE_THROUGH_FOR[blocker] ?? []).find((o) => !shown[o]);
      if (!option || !(await this.setSeeThrough(option, true, signal))) break;
      at = await this.aim(point, signal);
    }
    return { at, clear: false };
  }

  /** What hides a world position at its screen point: a kind of object, `terrain`, or null when it is in plain view. */
  private async blocker(at: ScreenXY, point: WorldXYZ, strict: boolean): Promise<string | null> {
    const seen = await this.engine.pick(at);
    if (!seen || seen.ghost) return null;
    const key = seen.x === undefined || seen.y === undefined ? null : pieceKey(seen.x, seen.y);
    const here = key !== null && key === pieceKey(point.x, point.y);
    if (SOLID_TYPES.has(seen.type)) {
      if (here) return null;
      // Scenery on the build's own tiles is cleared by the build; a ride there is the one just placed, and it does hide things.
      if (seen.type !== "ride" && key !== null && this.ownTiles.has(key)) return null;
      return seen.type;
    }
    return strict && !here ? "terrain" : null;
  }

  /** One click on the toolbar's rotate button. */
  private async turnView(signal: AbortSignal): Promise<boolean> {
    const before = (await this.engine.uiState())?.rotation;
    if (before === undefined) return false;
    if (!(await this.choreographer.clickWidget("top_toolbar", undefined, "rotate_clockwise", {}, signal))) return false;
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

  /** Ticks or unticks a see-through option in the toolbar's view menu: press the button, slide to the entry, let go. */
  private async setSeeThrough(option: MotorSeeThrough, on: boolean, signal: AbortSignal): Promise<boolean> {
    const { engine, choreographer } = this;
    const isOn = async (): Promise<boolean> => (await engine.uiState())?.seeThrough[option] === true;
    // The game clears these by itself when a construction window closes, so the list is only a hint.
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
      {
        targetWidth: Math.min(item.right - item.left, item.bottom - item.top) + 1,
      },
      signal,
    );
  }

  private async clickItem(item: MotorListItem, signal: AbortSignal): Promise<void> {
    await this.hoverItem(item, signal);
    await this.engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    await this.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await this.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
  }

  /** Waits for the game to get somewhere, or gives the flow up. */
  private async need<T>(
    probe: () => Promise<T | null | false | undefined>,
    what: string,
    signal: AbortSignal,
  ): Promise<T> {
    const value = await this.engine.waitFor(probe, REACT_MS, signal);
    if (value === null) throw new UiFlowError(`timed out waiting for ${what}`);
    return value;
  }

  /** Stops using the windows for this build; later clicks must not be real ones. */
  private async abandon(): Promise<void> {
    this.abandoned = true;
    await this.engine.setPlacement(null).catch(() => {});
    await this.engine.capture(false).catch(() => false);
  }
}
