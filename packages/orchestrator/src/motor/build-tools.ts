import {
  TILE_SIZE,
  dirDelta,
  type EngineActionCall,
  type EngineActionResult,
  type MotorActionEntry,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import { num } from "./ui-operator.ts";
import { REACT_MS, UiFlowError } from "./ui-gestures.ts";
import type { WorldSight } from "./world-sight.ts";

/** A placement click either shows up in the action log within this, or did nothing. */
export const PLACE_MS = 1200;

export function tileCentre(x: number, y: number, z: number): WorldXYZ {
  return { x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2, z };
}

/** The hut tool looks for the station on the cursor side of the tile. */
export function hutTarget(x: number, y: number, z: number, direction: number): WorldXYZ {
  const centre = tileCentre(x, y, z);
  const { dx, dy } = dirDelta(direction);
  return { x: centre.x + dx * TILE_SIZE / 4, y: centre.y + dy * TILE_SIZE / 4, z };
}

export function sameSpot(entry: MotorActionEntry, call: EngineActionCall, keys: readonly string[]): boolean {
  return keys.every((key) => num(entry.args[key]) === num(call.args[key]));
}

export function okResult(cost: number): EngineActionResult {
  return { ok: true, error: 0, cost };
}

/** The two placement tools share a cursor and the same occlusion policy. */
export interface BuildTools {
  engine: MotorEngine;
  choreographer: Choreographer;
  worldSight: WorldSight;
}

/** Waits for the game to get somewhere, or gives the flow up. */
export async function need<T>(
  engine: MotorEngine,
  probe: () => Promise<T | null | false | undefined>,
  what: string,
  signal: AbortSignal,
): Promise<T> {
  const value = await engine.waitFor(probe, REACT_MS, signal);
  if (value === null) throw new UiFlowError(`timed out waiting for ${what}`);
  return value;
}
