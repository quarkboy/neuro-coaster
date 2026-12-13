import type { MotorListItem, ScreenXY } from "@neuro-coaster/protocol";
import type { MotorEngine } from "./engine.ts";
import { MOTOR_TIMING } from "./trajectories.ts";

/** Thrown when a window cannot reach the requested control. */
export class UiFlowError extends Error {}

/** Real milliseconds to wait for a window or preview to react. */
export const REACT_MS = 2500;

type Rect = { left: number; top: number; right: number; bottom: number };

export function hasRect<T extends Partial<Rect>>(value: T): value is T & Rect {
  return value.left !== undefined && value.top !== undefined && value.right !== undefined && value.bottom !== undefined;
}

export function centre(rect: Rect): ScreenXY {
  return { x: Math.round((rect.left + rect.right) / 2), y: Math.round((rect.top + rect.bottom) / 2) };
}

/** Rows use their height as the target width. Grid cells can be narrower. */
export async function hoverItem(
  engine: MotorEngine,
  item: MotorListItem,
  signal: AbortSignal,
  shape: "cell" | "row" = "cell",
): Promise<void> {
  if (!item.visible || !hasRect(item)) throw new UiFlowError("list entry is not on screen");
  const height = item.bottom - item.top + 1;
  const targetWidth = shape === "row" ? height : Math.min(item.right - item.left + 1, height);
  await engine.moveCursor(centre(item), { targetWidth }, signal);
}

export async function clickItem(
  engine: MotorEngine,
  item: MotorListItem,
  signal: AbortSignal,
  shape: "cell" | "row",
): Promise<void> {
  await hoverItem(engine, item, signal, shape);
  await engine.wait(MOTOR_TIMING.readPauseMs / 4, signal);
  await engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
  await engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
}
