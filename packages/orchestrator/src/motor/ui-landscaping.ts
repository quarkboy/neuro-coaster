import {
  ClearableItemFlag,
  DIR_DELTAS,
  MapSelectType,
  SceneryType,
  TILE_SIZE,
  tileToWorld,
  worldToTile,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type MotorWindowKind,
  type ScreenXY,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import type { BuildStepContext } from "../stage/stage.ts";
import { MOTOR_TIMING } from "./trajectories.ts";
import { finiteNumber as num, resultOf, UiFlowError, type FlowOutcome, type UiOperator } from "./ui-operator.ts";

const TOOL_WINDOWS: ReadonlyArray<{ toolbar: string; kind: MotorWindowKind }> = [
  { toolbar: "clear_scenery", kind: "clear_scenery" },
  { toolbar: "land", kind: "land" },
  { toolbar: "water", kind: "water" },
  { toolbar: "scenery", kind: "scenery" },
];

const CLEAR_TOGGLES: ReadonlyArray<{ flag: number; key: string }> = [
  { flag: ClearableItemFlag.SMALL_SCENERY, key: "small_scenery" },
  { flag: ClearableItemFlag.LARGE_SCENERY, key: "large_scenery" },
  { flag: ClearableItemFlag.FOOTPATHS, key: "footpath" },
  { flag: ClearableItemFlag.WALLS, key: "walls" },
  { flag: ClearableItemFlag.PATH_ADDITIONS, key: "footpath_additions" },
];

const MAX_TOOL_SIZE = 64;

const DRAG_STEP_PX = 28;

interface SquareTarget {
  size: number;
  cx: number;
  cy: number;
}

function squareTargetOf(args: Record<string, unknown>): SquareTarget | null {
  const x1 = num(args.x1);
  const y1 = num(args.y1);
  const x2 = num(args.x2);
  const y2 = num(args.y2);
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return null;

  const tx1 = worldToTile(Math.min(x1, x2));
  const ty1 = worldToTile(Math.min(y1, y2));
  const tx2 = worldToTile(Math.max(x1, x2));
  const ty2 = worldToTile(Math.max(y1, y2));
  const width = tx2 - tx1 + 1;
  const height = ty2 - ty1 + 1;
  if (width !== height || width < 1 || width > MAX_TOOL_SIZE) return null;

  return {
    size: width,
    // Matches `Land.cpp`: `mapTile - (size - 1) * 16` floored to tile start lands cleanly on `(tx1, ty1)`.
    cx: tileToWorld(tx1) + width * (TILE_SIZE / 2),
    cy: tileToWorld(ty1) + width * (TILE_SIZE / 2),
  };
}

const DECORATION_ACTIONS = new Set([
  ...["smallscenery", "wall", "largescenery", "banner"].flatMap(prefix =>
    ["place", "remove", "setcolour"].map(suffix => prefix + suffix)),
  "bannersetstyle", "bannersetname", "signsetname",
]);

const LANDSCAPING_ACTIONS = new Set([
  "clearscenery",
  "surfacesetstyle",
  "landraise",
  "landlower",
  "waterraise",
  "waterlower",
  ...DECORATION_ACTIONS,
  "footpathadditionplace",
  "footpathadditionremove",
]);

/**
 * Drives landscaping steps (`furnish_area`, `decorate_area`, `terraform_zone`)
 * through OpenRCT2's native `clear_scenery`, `land`, `water`, and `scenery` windows
 * using real pointer capture, tool sizing, drags, and grid selections.
 *
 * Non-landscaping steps or unsupported shapes cleanly fall back to
 * `fallbackStep` + direct `executeBatch`.
 */
export class UiLandscaping {
  private readonly operator: UiOperator;
  private readonly client: IpcClient;
  private readonly fallbackStep: (step: BuildStep, ctx: BuildStepContext) => Promise<void>;
  private readonly note: (message: string) => void;
  private selectedSceneryKey: string | null = null;

  constructor(
    operator: UiOperator,
    client: IpcClient,
    fallbackStep: (step: BuildStep, ctx: BuildStepContext) => Promise<void>,
    note: (message: string) => void = () => {},
  ) {
    this.operator = operator;
    this.client = client;
    this.fallbackStep = fallbackStep;
    this.note = note;
  }

  async performSteps(
    steps: readonly BuildStep[],
    stopOnError: boolean,
    signal?: AbortSignal,
    checkpoint?: (index: number) => void,
  ): Promise<ExecuteBatchResult> {
    this.selectedSceneryKey = null;
    const results: EngineActionResult[] = [];
    let completedCount = 0;

    try {
      for (let i = 0; i < steps.length; i++) {
        signal?.throwIfAborted();
        checkpoint?.(i);
        const step = steps[i]!;
        let outcome: FlowOutcome = null;

        if (this.operator.usable && LANDSCAPING_ACTIONS.has(step.call.action)) {
          outcome = await this.runStepFlow(step, signal);
        }

        if (outcome === null) {
          await this.operator.engine.run(async (s) => {
            await this.operator.prepare(s);
            for (const entry of TOOL_WINDOWS) {
              if (await this.operator.inspect(entry.kind)) {
                if (entry.kind === "scenery") this.selectedSceneryKey = null;
                await this.operator.close(entry.kind, undefined, s);
              }
            }
          }, signal).catch(() => {});
          await this.operator.engine.capture(false).catch(() => false);
          await this.fallbackStep(step, { index: i, total: steps.length, signal });
          const direct = (await this.client.executeBatch([step.call], true)).results[0] ?? {
            ok: false,
            error: 1,
            cost: 0,
          };
          outcome = direct;
        }

        results.push(outcome);
        if (outcome.ok) {
          completedCount++;
        } else if (stopOnError) {
          break;
        }
      }
      return { results, completedCount };
    } catch (err) {
      await this.operator.dropEverything();
      throw err;
    }
  }

  private async runStepFlow(step: BuildStep, signal?: AbortSignal): Promise<FlowOutcome> {
    try {
      return await this.operator.engine.run(async (s) => {
        await this.operator.prepare(s);
        return this.executeWindowStep(step, s);
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(`${step.call.action}: not done through windows (${err.message}); running directly.`);
      return null;
    }
  }

  private async executeWindowStep(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const { call } = step;
    if (DECORATION_ACTIONS.has(call.action)) return this.decorate(step, signal);
    switch (call.action) {
      case "clearscenery":
        return this.runClearScenery(step, signal);
      case "surfacesetstyle":
        return this.runPaintSurface(step, signal);
      case "landraise":
      case "landlower":
        return this.runLandHeight(step, call.action === "landraise" ? "up" : "down", signal);
      case "waterraise":
      case "waterlower":
        return this.runWaterHeight(step, call.action === "waterraise" ? "up" : "down", signal);
      case "footpathadditionremove":
        return this.runRemoveAddition(step, signal);
      case "footpathadditionplace":
        return this.runSceneryPlace(step, signal);
      default:
        return null;
    }
  }

  private async openToolWindow(kind: MotorWindowKind, signal: AbortSignal): Promise<void> {
    const op = this.operator;
    for (const entry of TOOL_WINDOWS) {
      if (entry.kind === kind) continue;
      if (await op.inspect(entry.kind)) {
        if (entry.kind === "scenery") this.selectedSceneryKey = null;
        await op.close(entry.kind, undefined, signal);
      }
    }
    const spec = TOOL_WINDOWS.find((t) => t.kind === kind);
    if (!spec) throw new UiFlowError(`unknown tool window ${kind}`);
    const alreadyOpen = (await op.inspect(kind)) !== null;
    await op.openFromToolbar(spec.toolbar, spec.kind, signal);
    if (!alreadyOpen) {
      await op.parkWindow(spec.kind, undefined, signal);
    }
  }

  private async findTargetSpot(step: BuildStep, cx: number, cy: number, signal: AbortSignal): Promise<ScreenXY | null> {
    const z = step.z ?? 0;
    return this.operator.findInWorld(
      { x: cx, y: cy, z },
      (p) => p.type !== "none",
      signal,
      { reach: 14, strict: true },
    );
  }

  private async runClearScenery(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const sq = squareTargetOf(step.call.args);
    const itemsToClear = num(step.call.args.itemsToClear);
    if (!sq || itemsToClear === undefined) return null;

    await this.openToolWindow("clear_scenery", signal);
    if (!(await this.operator.setToolSize("clear_scenery", sq.size, signal))) return null;

    for (const toggle of CLEAR_TOGGLES) {
      const wanted = (itemsToClear & toggle.flag) !== 0;
      await op.setChecked("clear_scenery", undefined, toggle.key, wanted, signal);
    }

    const spot = await this.findTargetSpot(step, sq.cx, sq.cy, signal);
    if (!spot) return null;

    const mark = await op.engine.actionMark();
    await op.clickAt(spot, signal);
    const entry = await op.awaitAction(mark, "clearscenery", signal);
    return entry ? resultOf(entry) : null;
  }

  private async runPaintSurface(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const sq = squareTargetOf(step.call.args);
    const surfaceStyle = num(step.call.args.surfaceStyle);
    if (!sq || surfaceStyle === undefined) return null;

    await this.openToolWindow("land", signal);
    await op.setChecked("land", undefined, "mountain_mode", false, signal);
    await op.setChecked("land", undefined, "paint_mode", true, signal);
    if (!(await this.operator.setToolSize("land", sq.size, signal))) return null;

    const currentSurface = (await op.engine.uiState())?.land?.surface;
    if (currentSurface !== surfaceStyle) {
      if (!(await op.clickable("land", undefined, "floor"))) return null;
      const picked = await op.chooseFromDropdown("land", undefined, "floor", { terrainSurface: surfaceStyle }, signal);
      if (!picked) {
        throw new UiFlowError(`terrain surface #${surfaceStyle} was not in the Land floor dropdown`);
      }
    }

    const spot = await this.findTargetSpot(step, sq.cx, sq.cy, signal);
    if (!spot) return null;

    const mark = await op.engine.actionMark();
    await op.clickAt(spot, signal);
    const entry = await op.awaitAction(mark, "surfacesetstyle", signal);
    return entry ? resultOf(entry) : null;
  }

  private async runLandHeight(step: BuildStep, dir: "up" | "down", signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const selType = num(step.call.args.selectionType);
    const sq = squareTargetOf(step.call.args);
    if (!sq || (selType !== undefined && selType !== MapSelectType.FULL)) return null;

    // If surface paint style was previously picked, reopening `land` clears `gLandToolTerrainSurface`.
    if ((await op.engine.uiState())?.land?.surface !== undefined && (await op.engine.uiState())!.land!.surface !== -1) {
      if (await op.inspect("land")) {
        await op.close("land", undefined, signal);
      }
    }
    await this.openToolWindow("land", signal);
    await op.setChecked("land", undefined, "mountain_mode", false, signal);
    await op.setChecked("land", undefined, "paint_mode", false, signal);
    if (!(await this.operator.setToolSize("land", sq.size, signal))) return null;

    const spot = await this.findTargetSpot(step, sq.cx, sq.cy, signal);
    if (!spot) return null;

    return this.dragVertically(step.call.action, spot, dir, signal);
  }

  private async runWaterHeight(step: BuildStep, dir: "up" | "down", signal: AbortSignal): Promise<FlowOutcome> {
    const sq = squareTargetOf(step.call.args);
    if (!sq) return null;

    await this.openToolWindow("water", signal);
    if (!(await this.operator.setToolSize("water", sq.size, signal))) return null;

    const spot = await this.findTargetSpot(step, sq.cx, sq.cy, signal);
    if (!spot) return null;

    return this.dragVertically(step.call.action, spot, dir, signal);
  }

  private async dragVertically(
    actionName: string,
    spot: ScreenXY,
    dir: "up" | "down",
    signal: AbortSignal,
  ): Promise<FlowOutcome> {
    const op = this.operator;
    const dy = dir === "up" ? -DRAG_STEP_PX : DRAG_STEP_PX;
    const mark = await op.engine.actionMark();

    await op.engine.moveCursor(spot, { cursor: "arrow", targetWidth: 16 }, signal);
    await op.engine.wait(MOTOR_TIMING.quickPressMs, signal);
    await op.engine.cursorAction("press", {}, signal);
    try {
      const targetY = Math.max(4, spot.y + dy);
      await op.engine.moveCursor({ x: spot.x, y: targetY }, { targetWidth: 12 }, signal);
      await op.engine.wait(MOTOR_TIMING.quickPressMs * 2, signal);
    } finally {
      await op.engine.cursorAction("release", {}).catch(() => {});
    }

    const entry = await op.awaitAction(mark, actionName, signal);
    return entry ? resultOf(entry) : null;
  }

  private async runRemoveAddition(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const { args } = step.call;
    const x = num(args.x), y = num(args.y), z = num(args.z);
    if (!op.engine.canRemoveAddition || x === undefined || y === undefined || z === undefined) return null;
    // The clear tool enables right-click removal without previewing another object.
    await this.openToolWindow("clear_scenery", signal);
    this.selectedSceneryKey = null;
    const spot = await op.findInWorld(
      { x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z },
      p => p.type === "path_addition" && p.x === x && p.y === y && p.z === z,
      signal, { entities: true, reach: 24, strict: true },
    );
    if (!spot) return null;
    const mark = await op.engine.actionMark();
    await op.engine.moveCursor(spot, { cursor: "arrow", targetWidth: 6, then: "removeAddition",
      additionTarget: { x, y, z } }, signal);
    const entry = await op.awaitAction(mark, "footpathadditionremove", signal,
      e => e.args.x === x && e.args.y === y && e.args.z === z);
    return entry ? resultOf(entry) : null;
  }

  private async selectObject(sceneryType: number, objectIdx: number, signal: AbortSignal) {
    const op = this.operator;
    const sceneryKey = `${sceneryType}:${objectIdx}`;
    const wasOpen = (await op.inspect("scenery")) !== null;

    await this.openToolWindow("scenery", signal);
    if (!wasOpen) this.selectedSceneryKey = null;

    await op.setChecked("scenery", undefined, "repaint", false, signal);
    await op.setChecked("scenery", undefined, "eyedropper", false, signal);
    await op.setChecked("scenery", undefined, "build_cluster", false, signal);

    const selectionMatches = async () => {
      const state = await op.engine.uiState();
      // Older motors expose only the window, without its selected entry.
      return state?.sceneryObject === undefined ||
        (state.sceneryType === sceneryType && state.sceneryObject === objectIdx);
    };
    if (this.selectedSceneryKey !== sceneryKey || !(await selectionMatches())) {
      let located = await op.engine.locate({
        kind: "scenery",
        sceneryType,
        sceneryObject: objectIdx,
        scroll: true,
      });
      if (!located) {
        throw new UiFlowError(`scenery object ${sceneryKey} not found in Scenery window`);
      }
      if (located.index < 0) {
        const tabLoc = await op.engine.locate({
          kind: "scenery",
          sceneryType,
          sceneryObject: objectIdx,
          tab: true,
        });
        if (!tabLoc || tabLoc.left === undefined || tabLoc.top === undefined || tabLoc.right === undefined || tabLoc.bottom === undefined) {
          throw new UiFlowError(`scenery tab for ${sceneryKey} is not reachable`);
        }
        await op.clickAt(
          {
            x: Math.round((tabLoc.left + tabLoc.right) / 2),
            y: Math.round((tabLoc.top + tabLoc.bottom) / 2),
          },
          signal,
        );
        located = await op.engine.locate({
          kind: "scenery",
          sceneryType,
          sceneryObject: objectIdx,
          scroll: true,
        });
      }
      if (!located || located.index < 0) {
        throw new UiFlowError(`scenery item ${sceneryKey} could not be selected`);
      }
      // The window can resize while the pointer crosses its grid. Re-locate
      // once if the click armed a different item before clicking in the park.
      const row = { kind: "scenery" as const, sceneryType, sceneryObject: objectIdx, scroll: true };
      await op.clickListRow(row, signal);
      if (!(await selectionMatches())) {
        await op.clickListRow(row, signal);
        if (!(await selectionMatches())) throw new UiFlowError("Scenery selection did not match");
      }
      this.selectedSceneryKey = sceneryKey;
    }

  }

  private async palette(call: EngineActionCall, signal: AbortSignal) {
    const op = this.operator;
    const channels = ["primary", "secondary", "tertiary"];
    for (const [i, key] of channels.entries()) {
      const value = num(call.args[key + "Colour"]);
      const widget = key + "_colour";
      if (value === undefined || !(await op.clickable("scenery", undefined, widget))) continue;
      const state = await op.engine.uiState();
      if (state?.sceneryColours?.[i] === value) continue;
      const index = state?.colourOrder?.indexOf(value) ?? -1;
      if (index < 0 || !(await op.chooseFromDropdown("scenery", undefined, widget, { index }, signal))) {
        throw new UiFlowError("Cannot select " + key + " colour");
      }
      await op.need(key + " colour", async () => (await op.engine.uiState())?.sceneryColours?.[i] === value, signal);
    }
  }

  private async decorate(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const { call } = step;
    const { args, action, expectedFeature: feature } = call;
    const op = this.operator;
    const place = action.endsWith("place");
    const paint = action.endsWith("setcolour");
    const rename = action.endsWith("setname");
    const type = action.startsWith("smallscenery") ? SceneryType.SMALL :
      action.startsWith("wall") || feature?.type === "wall" ? SceneryType.WALL :
      action.startsWith("banner") ? SceneryType.BANNER : SceneryType.LARGE;
    const old = feature ?? call.expectedWall ?? call.expectedDecoration;
    if (!place && !old) return null;
    const direction = place ? Number(args.edge ?? args.direction) : old!.direction;
    const x = feature ? tileToWorld(feature.x) : Number(args.x);
    const y = feature ? tileToWorld(feature.y) : Number(args.y);
    const viewZ = step.z ?? feature?.z ?? Number(args.z);
    const request = { call, viewZ };
    if (place) await this.selectObject(type, Number(args.object), signal);
    else await this.openToolWindow("scenery", signal);
    const state = await op.engine.uiState();
    if (state?.sceneryRotation === undefined) {
      // Older motors can still click an unguarded, ground-level prop.
      if (action === "smallsceneryplace" && !call.exactScenery && !old && !args.z) {
        return this.runSceneryPlace(step, signal);
      }
      return null;
    }
    await op.setChecked("scenery", undefined, "repaint", paint, signal);
    if (place && type !== SceneryType.WALL && await op.clickable("scenery", undefined, "rotate")) {
      const turns = (direction + state.rotation - state.sceneryRotation) & 3;
      for (let i = 0; i < turns; i++) await op.click("scenery", undefined, "rotate", signal);
      await op.need("scenery rotation", async () => (await op.engine.uiState())?.sceneryRotation ===
        ((direction + state.rotation) & 3), signal);
    }
    if (place || paint) await this.palette(call, signal);
    const edge = type === SceneryType.WALL || type === SceneryType.BANNER ? DIR_DELTAS[direction] : undefined;
    const q = type === SceneryType.SMALL ? num(args.quadrant) : undefined;
    const dx = q !== undefined ? (q < 2 ? -8 : 8) : (edge?.dx ?? 0) * 13;
    const dy = q !== undefined ? (q === 1 || q === 2 ? 8 : -8) : (edge?.dy ?? 0) * 13;
    const spot = await op.sight.aim({ x: x + 16 + dx, y: y + 16 + dy, z: viewZ }, signal);
    await op.engine.moveCursor(spot, { cursor: "arrow", targetWidth: 7 }, signal);
    await op.engine.wait(MOTOR_TIMING.quickPressMs, signal);
    const mark = await op.engine.actionMark();
    const fail = (errorMessage: string) => ({ ok: false, error: 1, cost: 0, errorMessage });
    const { status } = await this.client.request("motor_scenery", request);
    if (status === "changed") return fail("Scenery changed before the click.");
    if (status !== "sent") throw new UiFlowError("Scenery cursor is off target");
    // Right clicking a sign opens its detail window. Its demolish button
    // differs from the banner window's button at the same position.
    if (!place && !paint && feature?.bannerId !== undefined) {
      const id = feature.bannerId;
      op.trackWindow("sign", id);
      try {
        await op.need("sign window", () => op.inspect("sign", id), signal);
        const check = async () => {
          const res = await this.client.request("motor_scenery", { ...request, checkOnly: true });
          if (res.status !== "sent") throw new UiFlowError("Sign changed");
        };
        if (action === "bannersetstyle") {
          await check();
          // Widget 5 is NO_ENTRY in Banner.cpp. The shared sign window
          // exposes it under the regular sign widget name in this motor.
          await op.click("sign", id, "remove_sign", signal);
        } else if (rename) {
          await op.click("sign", id, "rename", signal);
          await op.typeAndConfirm(String(args.name), signal, check);
        } else {
          await check();
          await op.click("sign", id, type === SceneryType.BANNER ? "remove_banner" : "remove_sign", signal);
        }
      } finally {
        await op.close("text_input", undefined, signal).catch(() => {});
        await op.close("sign", id, signal).catch(() => {});
      }
    }
    const entry = await op.awaitAction(mark, action, signal, e => rename || action === "bannersetstyle" ? e.args.id === args.id :
      e.args.x === x && e.args.y === y && (!place || e.args.object === args.object));
    if (place && type === SceneryType.BANNER) {
      const banner = await op.inspect("sign");
      if (banner) await op.close("sign", banner.number, signal).catch(() => {});
    }
    // A lost acknowledgement must never replay a paid click.
    return entry ? resultOf(entry) : fail("No matching game action after " + action);
  }

  private async runSceneryPlace(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const objectIdx = num(step.call.args.object);
    const wx = num(step.call.args.x);
    const wy = num(step.call.args.y);
    if (objectIdx === undefined || wx === undefined || wy === undefined) return null;

    const isSmall = step.call.action === "smallsceneryplace";
    if (!isSmall) await this.selectObject(SceneryType.PATH_ITEM, objectIdx, signal);
    const z = num(step.call.args.z) ?? step.z ?? 0;
    await op.engine.setPlacement(isSmall ? null : z);
    try {
      const spot = await op.findInWorld(
        { x: wx + TILE_SIZE / 2, y: wy + TILE_SIZE / 2, z },
        (p) =>
          (isSmall ? p.type === "terrain" || p.type === "scenery" :
            (p.type === "footpath" || p.type === "path_addition") && p.z === z) &&
          p.x === wx &&
          p.y === wy,
        signal,
        { reach: 16, strict: true },
      );
      if (!spot) return null;

      const mark = await op.engine.actionMark();
      await op.clickAt(spot, signal);
      const entry = await op.awaitAction(
        mark,
        step.call.action,
        signal,
        (e) => num(e.args.x) === wx && num(e.args.y) === wy && (isSmall || num(e.args.z) === z) && num(e.args.object) === objectIdx,
      );
      return entry ? resultOf(entry) : null;
    } finally {
      await op.engine.setPlacement(null).catch(() => false);
    }
  }
}

export type { EngineActionCall };
