import {
  ClearableItemFlag,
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
const SIZE_ARROWS_THRESHOLD = 6;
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

const LANDSCAPING_ACTIONS = new Set([
  "clearscenery",
  "surfacesetstyle",
  "landraise",
  "landlower",
  "waterraise",
  "waterlower",
  "smallsceneryplace",
  "footpathadditionplace",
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
  ): Promise<ExecuteBatchResult> {
    this.selectedSceneryKey = null;
    const results: EngineActionResult[] = [];
    let completedCount = 0;

    try {
      for (let i = 0; i < steps.length; i++) {
        signal?.throwIfAborted();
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
      case "smallsceneryplace":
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

  private async setToolSize(kind: MotorWindowKind, wanted: number, signal: AbortSignal): Promise<boolean> {
    const op = this.operator;
    const state = await op.engine.uiState();
    const current = state?.land?.size;
    if (current === undefined) return false;
    if (current === wanted) return true;

    const diff = wanted - current;
    if (Math.abs(diff) <= SIZE_ARROWS_THRESHOLD) {
      const key = diff > 0 ? "size_increase" : "size_decrease";
      if (!(await op.clickable(kind, undefined, key))) return false;
      if (!(await op.choreographer.hoverWidget(kind, undefined, key, signal))) return false;
      for (let i = 0; i < Math.abs(diff); i++) {
        await op.engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
        await op.engine.wait(MOTOR_TIMING.quickPressMs, signal);
      }
    } else if (await op.clickable(kind, undefined, "size")) {
      await op.click(kind, undefined, "size", signal);
      await op.typeAndConfirm(String(wanted), signal);
    } else {
      return false;
    }
    const after = (await op.engine.uiState())?.land?.size;
    return after === wanted;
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
    if (!(await this.setToolSize("clear_scenery", sq.size, signal))) return null;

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
    if (!(await this.setToolSize("land", sq.size, signal))) return null;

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
    if (!(await this.setToolSize("land", sq.size, signal))) return null;

    const spot = await this.findTargetSpot(step, sq.cx, sq.cy, signal);
    if (!spot) return null;

    return this.dragVertically(step.call.action, spot, dir, signal);
  }

  private async runWaterHeight(step: BuildStep, dir: "up" | "down", signal: AbortSignal): Promise<FlowOutcome> {
    const sq = squareTargetOf(step.call.args);
    if (!sq) return null;

    await this.openToolWindow("water", signal);
    if (!(await this.setToolSize("water", sq.size, signal))) return null;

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

  private async runSceneryPlace(step: BuildStep, signal: AbortSignal): Promise<FlowOutcome> {
    const op = this.operator;
    const objectIdx = num(step.call.args.object);
    const wx = num(step.call.args.x);
    const wy = num(step.call.args.y);
    if (objectIdx === undefined || wx === undefined || wy === undefined) return null;

    const isSmall = step.call.action === "smallsceneryplace";
    const sceneryType = isSmall ? SceneryType.SMALL : SceneryType.PATH_ITEM;
    const sceneryKey = `${sceneryType}:${objectIdx}`;
    const wasOpen = (await op.inspect("scenery")) !== null;

    await this.openToolWindow("scenery", signal);
    if (!wasOpen) this.selectedSceneryKey = null;

    await op.setChecked("scenery", undefined, "repaint", false, signal);
    await op.setChecked("scenery", undefined, "eyedropper", false, signal);
    await op.setChecked("scenery", undefined, "build_cluster", false, signal);

    if (this.selectedSceneryKey !== sceneryKey) {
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
      await op.clickListRow(
        { kind: "scenery", sceneryType, sceneryObject: objectIdx, scroll: true },
        signal,
      );
      this.selectedSceneryKey = sceneryKey;
    }

    const z = num(step.call.args.z) ?? step.z ?? 0;
    await op.engine.setPlacement(isSmall ? null : z);
    try {
      const spot = await op.findInWorld(
        { x: wx + TILE_SIZE / 2, y: wy + TILE_SIZE / 2, z },
        (p) =>
          (isSmall ? p.type === "terrain" || p.type === "scenery" : p.type === "footpath") &&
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
        (e) => num(e.args.x) === wx && num(e.args.y) === wy && num(e.args.object) === objectIdx,
      );
      return entry ? resultOf(entry) : null;
    } finally {
      await op.engine.setPlacement(null).catch(() => false);
    }
  }
}

export type { EngineActionCall };
