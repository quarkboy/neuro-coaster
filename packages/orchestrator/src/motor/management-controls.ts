import {
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type GuestsSummary,
  type MotorActionEntry,
  type MotorWindowKind,
  type ParkSnapshot,
  type ResearchSummary,
  type RideSummary,
  type StaffSummary,
} from "@neuro-coaster/protocol";
import { finiteNumber as num, MAX_SPINNER_CLICKS, resultOf, type FlowOutcome, type UiOperator } from "./ui-operator.ts";

/** The game state and the direct route the flows fall back on; `IpcClient` in a live session. */
export interface ManagementLink {
  getRides(): Promise<RideSummary[]>;
  getObjects?(type: "ride"): Promise<{ objects: import("@neuro-coaster/protocol").LoadedObjectSummary[] }>;
  getStaff(): Promise<StaffSummary[]>;
  getSnapshot(): Promise<ParkSnapshot>;
  getResearch(): Promise<ResearchSummary>;
  getGuestsSummary(): Promise<GuestsSummary>;
  executeBatch(calls: EngineActionCall[], stopOnError?: boolean): Promise<ExecuteBatchResult>;
}

export interface ManagementContext {
  operator: UiOperator;
  link: ManagementLink;
  note: (message: string) => void;
}

/** Dollars as the game's prompt expects them, from tenths of a dollar. */
export function moneyText(tenths: number): string {
  return (tenths / 10).toFixed(2);
}

export function argEquals(entry: MotorActionEntry, name: string, value: unknown): boolean {
  const got = entry.args[name];
  if (typeof value === "boolean") return Boolean(got) === value;
  return got === value || (num(got) !== undefined && num(got) === num(value));
}

interface SpinOptions {
  kind: MotorWindowKind;
  number: number | undefined;
  /** Key of the value field; its arrows are `up` and `down`. */
  value: string;
  up: string;
  down: string;
  action: string;
  /** Name of the action argument that carries the value. */
  arg: string;
  current: number;
  target: number;
  /** What one arrow click changes the value by. */
  step: number;
  /** Clicking the value opens a prompt to type one in. */
  typable: boolean;
  matches?: (entry: MotorActionEntry) => boolean;
}

/**
 * Brings a spinner to a value: a few clicks on an arrow when it is close,
 * otherwise a click on the value and the number typed into the prompt.
 * Null when the control is not there or the game did something else.
 */
export async function spinTo(op: UiOperator, o: SpinOptions, signal: AbortSignal): Promise<FlowOutcome> {
  const delta = o.target - o.current;
  if (delta === 0) return null;
  const arrow = delta > 0 ? o.up : o.down;
  const clicks = Math.abs(delta) / o.step;
  const matches = o.matches ?? (() => true);

  // No arrow, no control: the park does not charge for this (the direct action explains why).
  if (!(await op.clickable(o.kind, o.number, arrow))) return null;

  let entry: MotorActionEntry | null = null;
  if (Number.isInteger(clicks) && clicks <= MAX_SPINNER_CLICKS) {
    entry = await op.stepSpinner(o.kind, o.number, arrow, clicks, o.action, signal);
  } else if (o.typable && (await op.clickable(o.kind, o.number, o.value))) {
    const mark = await op.engine.actionMark();
    await op.click(o.kind, o.number, o.value, signal);
    await op.typeAndConfirm(moneyText(o.target), signal);
    entry = await op.awaitAction(mark, o.action, signal, matches);
  } else {
    return null;
  }
  if (!entry) return null;
  // A refusal is the game's answer; anything else must be exactly the planned value.
  return !entry.ok || argEquals(entry, o.arg, o.target) ? resultOf(entry) : null;
}

export function finish(results: EngineActionResult[]): ExecuteBatchResult {
  return { results, completedCount: results.filter((r) => r.ok).length };
}
