import {
  decodeMapTiles,
  dirDelta,
  FootpathConstructFlag,
  TILE_SIZE,
  tileKey,
  worldToTile,
  type EngineActionCall,
  type EngineActionResult,
  type MotorUiState,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import { num, UiFlowError } from "./ui-operator.ts";
import { MOTOR_TIMING } from "./trajectories.ts";
import type { ConstructionView } from "./construction-view.ts";

import { hoverItem, REACT_MS } from "./ui-gestures.ts";
import { PLACE_MS, need, okResult, sameSpot, tileCentre, type BuildTools } from "./build-tools.ts";

/** How long the game gets to show its preview of a path piece where the plan wants it. */
const GHOST_MS = 900;
/** One step of path height: what a sloped piece climbs. */
const PATH_STEP = 16;

/** The direction buttons of the Footpaths window, in screen order. */
const DIRECTION_KEYS = ["direction_nw", "direction_ne", "direction_sw", "direction_se"] as const;
/** Its slope buttons, indexed by the game's own numbering: level, up, down. */
const PITCH_KEYS = ["level", "slope_up", "slope_down"] as const;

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

function manualDirection(call: EngineActionCall): boolean {
  const direction = num(call.args.direction);
  return direction !== undefined && direction >= 0 && direction < 4;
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

/** Keep the path history and pinned-height count local to this build. */
export function pathPlacement(
  { engine, choreographer, worldSight }: BuildTools,
  client: IpcClient,
  view: ConstructionView,
) {
  const laid = new Map<string, PathPiece>();
  let pinnedPieces = 0;

  /**
   * Lays one piece of path the way a player has to: on the ground with the
   * click-to-place tool, which reads height and slope off the land, and off
   * the ground piece by piece from an existing path, with the window's
   * direction and slope buttons and its Build button. The game's own preview
   * is checked against the plan before every click.
   */
  async function placePath(
    step: BuildStep,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const x = num(call.args.x);
    const y = num(call.args.y);
    const z = num(call.args.z);
    const object = num(call.args.object);
    if (x === undefined || y === undefined || z === undefined || object === undefined) return null;
    const flags = num(call.args.constructFlags) ?? 0;
    const sloped = (num(call.args.slopeType) ?? 0) !== 0;
    const target: PathPiece = { x, y, z, slope: sloped ? 4 | ((num(call.args.slopeDirection) ?? 0) & 3) : 0 };
    void step;

    await selectPathType(
      {
        queue: (flags & FootpathConstructFlag.QUEUE) !== 0,
        legacy: (flags & FootpathConstructFlag.LEGACY_PATH_OBJECT) !== 0,
        object,
      },
      signal,
    );
    await engine.setPlacement(null);

    await view.follow(call, signal);
    await choreographer.frameWorld(tileCentre(x, y, z), signal);

    // Already building piece by piece and this is the next piece along: carry on.
    let result = await constructPiece(target, call, signal);
    if (result) return result;

    const around = await piecesAround(target);
    if (around.nearGround && !manualDirection(call)) {
      result = await clickPathOnLand(target, call, signal);
      if (result) return result;
    }
    const start = findPathStart(target, around.paths, call);
    if (start && (await startPieceByPiece(start, signal))) {
      result = await constructPiece(target, call, signal);
      if (result) return result;
    }
    // Land clicks auto-connect. Preserve the planned direction if the
    // bridge tool cannot reach this particular queue piece.
    if (manualDirection(call)) return null;
    return await clickPathPinned(target, call, signal);
  }

  /** Waits for the click's `footpathplace` and checks it is the planned piece. Undefined when nothing was built. */
  async function pathPlaced(
    mark: number,
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const placed = await engine.waitFor(
      async () => (await engine.actionsSince(mark)).find((e) => e.action === "footpathplace" && e.ok) ?? null,
      PLACE_MS,
      signal,
    );
    if (!placed) return undefined;
    if (!sameSpot(placed, call, ["x", "y", "z"])) throw new UiFlowError("path landed off its planned tile");
    laid.set(pieceKey(target.x, target.y), target);
    return okResult(placed.cost);
  }

  /** True once the game previews exactly the planned piece. */
  async function previewMatches(target: PathPiece, signal: AbortSignal): Promise<boolean> {
    const shown = await engine.waitFor(
      async () => {
        const ghost = (await engine.uiState())?.path.ghost;
        return ghost &&
          ghost.x === target.x &&
          ghost.y === target.y &&
          ghost.z === target.z &&
          ghost.slope === target.slope
          ? true
          : null;
      },
      GHOST_MS,
      signal,
    );
    return shown === true;
  }

  /** The path pieces next to a tile, and whether the tile's own piece sits on the ground. */
  async function piecesAround(target: PathPiece): Promise<{ nearGround: boolean; paths: Map<string, PathPiece[]> }> {
    const paths = new Map<string, PathPiece[]>();
    let nearGround = true;
    const tx = worldToTile(target.x);
    const ty = worldToTile(target.y);
    try {
      const tiles = decodeMapTiles(await client.getMapTiles({ x0: tx - 1, y0: ty - 1, width: 3, height: 3 }));
      for (const tile of tiles) {
        if (tile.x === tx && tile.y === ty) {
          nearGround = target.z >= tile.surfaceZ && target.z <= tile.surfaceZ + 2 * PATH_STEP;
        }
        if (tile.hasPath) {
          paths.set(
            tileKey(tile.x, tile.y),
            [tile, ...(tile.upperPaths ?? [])].map((layer) => ({
              x: tile.x * TILE_SIZE,
              y: tile.y * TILE_SIZE,
              z: layer.pathZ,
              slope: layer.pathSlopeDir === null ? 0 : 4 | (layer.pathSlopeDir & 3),
            })),
          );
        }
      }
    } catch {
      // Without the map, only pieces of this build are known.
    }
    for (const [key, piece] of laid) paths.set(key, [piece, ...(paths.get(key) ?? [])]);
    return { nearGround, paths };
  }

  /** A neighbouring piece from which the target is one Build click away. Pieces of this build come first. */
  function findPathStart(target: PathPiece, paths: Map<string, PathPiece[]>, call: EngineActionCall): PathStart | null {
    let found: PathStart | null = null;
    for (let direction = 0; direction < 4; direction++) {
      if (manualDirection(call) && call.args.direction !== direction) continue;
      const delta = dirDelta(direction);
      const key = pieceKey(target.x - delta.dx * TILE_SIZE, target.y - delta.dy * TILE_SIZE);
      for (const piece of paths.get(key) ?? []) {
        const height = exitHeight(piece, direction);
        if (height === null || pitchFor(target, direction, height) === null) continue;
        if (laid.get(key) === piece) return { piece, direction, height };
        found ??= { piece, direction, height };
      }
    }
    return found;
  }

  /** The ordinary tool: point at the tile and click, with height and slope read off the land by the game. */
  async function clickPathOnLand(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const onTool = (ui: MotorUiState | null): boolean =>
      ui?.tool?.window === "footpath" && ui.tool.key === "construct_on_land";
    if (!onTool(await engine.uiState())) {
      if (!(await choreographer.clickWidget("footpath", undefined, "construct_on_land", {}, signal))) return undefined;
      if (!(await engine.waitFor(async () => onTool(await engine.uiState()) || null, REACT_MS, signal)))
        return undefined;
    }
    await view.ensure(signal);
    const point = tileCentre(target.x, target.y, target.slope === 0 ? target.z : target.z + PATH_STEP / 2);
    const { at } = await worldSight.sight(point, signal, { strict: true });
    await engine.moveCursor(at, { targetWidth: 32 }, signal);
    // The tool looks through scenery to the land, as it does for a player; what counts is its preview.
    if (!(await previewMatches(target, signal))) return undefined;
    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
    return await pathPlaced(mark, target, call, signal);
  }

  /** Switches to building piece by piece, starting from an existing piece next to the target. */
  async function startPieceByPiece(start: PathStart, signal: AbortSignal): Promise<boolean> {
    if ((await engine.uiState())?.path.mode !== "bridge_pick") {
      if (!(await choreographer.clickWidget("footpath", undefined, "construct_bridge_or_tunnel", {}, signal)))
        return false;
      const picking = await engine.waitFor(
        async () => (await engine.uiState())?.path.mode === "bridge_pick" || null,
        REACT_MS,
        signal,
      );
      if (!picking) return false;
    }
    // Click the piece near the edge the path leaves by; the game starts in the direction of the nearest edge.
    const delta = dirDelta(start.direction);
    const centre = tileCentre(start.piece.x, start.piece.y, start.height);
    const point = { x: centre.x + delta.dx * 10, y: centre.y + delta.dy * 10, z: centre.z };
    const { at, clear } = await worldSight.sight(point, signal, { strict: true });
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
  async function constructPiece(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | undefined> {
    const ui = await engine.uiState();
    const from = ui?.path.mode === "bridge" ? ui.path.from : undefined;
    if (!ui || !from) return undefined;
    let direction = -1;
    for (let d = 0; d < 4; d++) {
      const delta = dirDelta(d);
      if (from.x + delta.dx * TILE_SIZE === target.x && from.y + delta.dy * TILE_SIZE === target.y) direction = d;
    }
    if (manualDirection(call) && call.args.direction !== direction) return undefined;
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
      const set = await engine.waitFor(
        async () => (await engine.uiState())?.path.slope === pitch || null,
        REACT_MS,
        signal,
      );
      if (!set) return undefined;
    }
    if (!(await previewMatches(target, signal))) return undefined;
    await view.ensure(signal);

    if (!(await choreographer.hoverWidget("footpath", undefined, "construct", signal))) return undefined;
    const mark = await engine.actionMark();
    await engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
    return await pathPlaced(mark, target, call, signal);
  }

  /**
   * Last resort for a piece the path tools cannot reach by themselves (nothing
   * to continue from, or the spot cannot be brought into view): the ordinary
   * tool with the height and slope pinned from the plan.
   */
  async function clickPathPinned(
    target: PathPiece,
    call: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult | null> {
    const onTool = (ui: MotorUiState | null): boolean =>
      ui?.tool?.window === "footpath" && ui.tool.key === "construct_on_land";
    if (!onTool(await engine.uiState())) {
      await choreographer.clickWidget("footpath", undefined, "construct_on_land", {}, signal);
      await need(engine, async () => onTool(await engine.uiState()), "footpath tool", signal);
    }
    await view.ensure(signal);
    await engine.setPlacement(target.z, target.slope);
    try {
      const { at } = await worldSight.sight(tileCentre(target.x, target.y, target.z), signal, { strict: false });
      const mark = await engine.actionMark();
      await engine.moveCursor(at, { targetWidth: 32, then: "click", holdMs: MOTOR_TIMING.quickPressMs }, signal);
      // A refusal is left to the planned action, which reports the reason properly.
      const result = (await pathPlaced(mark, target, call, signal)) ?? null;
      if (result) pinnedPieces++;
      return result;
    } finally {
      await engine.setPlacement(null).catch(() => {});
    }
  }

  /** Closes the footpath window by its X once the paths are laid. */
  async function putAwayPathTool(signal: AbortSignal): Promise<void> {
    if (!(await engine.inspectWindow("footpath"))) return;
    await engine.setPlacement(null);
    await choreographer.clickWidget("footpath", undefined, "close", {}, signal);
    await engine.waitFor(async () => (await engine.inspectWindow("footpath")) === null, REACT_MS, signal);
  }

  /** Opens the footpath window if need be and chooses the wanted surface in it. */
  async function selectPathType(
    want: { queue: boolean; legacy: boolean; object: number },
    signal: AbortSignal,
  ): Promise<void> {
    if (!(await engine.inspectWindow("footpath"))) {
      if (!(await choreographer.clickWidget("top_toolbar", undefined, "path", {}, signal))) {
        throw new UiFlowError("Footpaths button not clickable");
      }
      await need(engine, () => engine.inspectWindow("footpath"), "footpath window", signal);
      // The game puts it wherever there is room, which is often right over the site.
      await worldSight.parkWindow("footpath", undefined, signal);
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
    if (
      !(await choreographer.hoverWidget("footpath", undefined, want.queue ? "queue_type" : "footpath_type", signal))
    ) {
      throw new UiFlowError("path type button not clickable");
    }
    await engine.cursorAction("press", {}, signal);
    try {
      await need(engine, async () => (await engine.uiState())?.dropdown ?? null, "path type menu", signal);
      const entry = await engine.locate({ kind: "dropdown", pathObject: want.object, legacy: want.legacy });
      if (!entry) throw new UiFlowError("path type is not in the menu");
      await hoverItem(engine, entry, signal);
      await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
    } finally {
      await engine.cursorAction("release", {}).catch(() => {});
    }
    await need(engine, async () => selected(await engine.uiState()), "path type selected", signal);
  }

  function takePinnedCount(): number {
    const count = pinnedPieces;
    pinnedPieces = 0;
    return count;
  }

  return { placePath, putAwayPathTool, takePinnedCount };
}
