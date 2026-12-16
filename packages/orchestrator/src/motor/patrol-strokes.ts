import {
  pointKey,
  DIR_DELTAS,
  PatrolAreaMode,
  TILE_SIZE,
  tileKey,
  type EngineActionCall,
  type TileXY,
} from "@neuro-coaster/protocol";
import type { MotorEngine } from "./engine.ts";
import { UiFlowError } from "./ui-operator.ts";


/** Convert inclusive world rectangles to the final mask. A second press on a tile toggles it. */
export function patrolTarget(current: TileXY[], calls: EngineActionCall[]): TileXY[] {
  const target = new Map(current.map((p) => [pointKey(p), p]));
  for (const { args } of calls) {
    if (args.mode === PatrolAreaMode.CLEAR_ALL) {
      target.clear();
      continue;
    }
    const [x1, y1, x2, y2] = [args.x1, args.y1, args.x2, args.y2].map((v) => Number(v) / TILE_SIZE);
    if (
      ![x1, y1, x2, y2].every(Number.isInteger) ||
      x1 > x2 ||
      y1 > y2 ||
      (args.mode !== PatrolAreaMode.SET && args.mode !== PatrolAreaMode.UNSET)
    ) {
      throw new UiFlowError("Invalid patrol rectangle");
    }
    for (let y = y1; y <= y2; y++)
      for (let x = x1; x <= x2; x++) {
        if (args.mode === PatrolAreaMode.SET) target.set(tileKey(x, y), { x, y });
        else target.delete(tileKey(x, y));
      }
  }
  return [...target.values()];
}

/** Start at loose ends, continue straight where possible, and lift at gaps or mode changes. */
export function patrolStrokes(current: TileXY[], target: TileXY[]): TileXY[][] {
  const strokes: TileXY[][] = [];
  for (const [wanted, exclude] of [
    [target, current],
    [current, target],
  ]) {
    const remaining = new Map(wanted.map((p) => [pointKey(p), p]));
    for (const p of exclude) remaining.delete(pointKey(p));
    const neighbours = (p: TileXY) => DIR_DELTAS.filter((d) => remaining.has(tileKey(p.x + d.dx, p.y + d.dy)));
    const starts = [...remaining.values()]
      .map((p) => ({ p, degree: neighbours(p).length }))
      .sort((a, b) => a.degree - b.degree);
    for (const { p } of starts) {
      if (!remaining.has(pointKey(p))) continue;
      let at = p;
      let direction = -1;
      const stroke: TileXY[] = [];
      while (remaining.delete(pointKey(at))) {
        stroke.push(at);
        const choices = neighbours(at);
        const step = choices.find((d) => d.dir === direction) ?? choices[0];
        if (!step) break;
        direction = step.dir;
        at = remaining.get(tileKey(at.x + step.dx, at.y + step.dy))!;
      }
      strokes.push(stroke);
    }
  }
  return strokes;
}

/** Pack additions and removals separately. Every new press must start on
 * an untouched tile because the native tool toggles based on that tile. */
export function patrolBrushes(current: TileXY[], target: TileXY[], maxSize = 16) {
  const result: { size: number; stroke: TileXY[] }[] = [];
  for (const [wanted, exclude] of [[target, current], [current, target]]) {
    const remaining = new Map(wanted.map(p => [pointKey(p), p]));
    for (const p of exclude) remaining.delete(pointKey(p));
    const ordered = [...remaining.values()].sort((a, b) => a.y - b.y || a.x - b.x);
    for (let size = Math.min(maxSize, Math.floor(Math.sqrt(remaining.size))); size >= 2; size--) {
      const fits = (x: number, y: number) => {
        for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
          if (!remaining.has(tileKey(x + dx, y + dy))) return false;
        }
        return true;
      };
      for (const { x, y } of ordered) {
        if (!fits(x, y)) continue;
        // Captured pointers snap to tile starts. Even brushes therefore
        // use the higher of the two centre coordinates on each axis.
        const offset = Math.floor(size / 2);
        const vertical = !fits(x + size, y) && fits(x, y + size);
        const stroke: TileXY[] = [];
        let left = x, top = y;
        do {
          stroke.push({ x: left + offset, y: top + offset });
          for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
            remaining.delete(tileKey(left + dx, top + dy));
          }
          if (vertical) top += size;
          else left += size;
        } while (fits(left, top));
        result.push({ size, stroke });
      }
    }
    for (const stroke of patrolStrokes([], [...remaining.values()])) result.push({ size: 1, stroke });
  }
  // Change size once per group, even when both painting and erasing.
  return result.sort((a, b) => b.size - a.size);
}

export class PatrolToolError extends UiFlowError {}

export async function dragPatrol(engine: MotorEngine, id: number, stroke: TileXY[], signal: AbortSignal, size = 1, checkpoint?: () => void) {
  const centres = stroke.map((p) => ({ x: (p.x + 0.5) * TILE_SIZE, y: (p.y + 0.5) * TILE_SIZE, z: 0 }));
  for (let i = 0; i < centres.length; ) {
    checkpoint?.();
    signal.throwIfAborted();
    // Bound the time between capture renewals, even during a long straight run.
    const section = centres.slice(i, i + 24);
    let { points } = await engine.projectPatrol(section);
    const z = points[0]?.z;
    if (z === undefined) throw new UiFlowError("No patrol projection");
    for (const offset of [0, -160, 160, -280, 280]) {
      if (points[0]?.visible) break;
      await engine.pan({ ...section[0], z: z + offset }, 180, signal);
      points = (await engine.projectPatrol(section)).points;
    }
    const state = await engine.uiState();
    if (!state?.captured || state.patrolStaffId !== id) throw new PatrolToolError("Patrol brush is no longer active");
    if ((state.land?.size ?? 1) !== size) throw new PatrolToolError("Patrol brush size changed");
    const boundary = points.findIndex((p) => !p.visible || p.z !== z);
    if (!points.length || boundary === 0) throw new UiFlowError("Patrol tile obscured");
    const part = boundary < 0 ? points : points.slice(0, boundary);
    await engine.setPlacement(z);
    await engine.dragThrough(part, signal);
    i += part.length;
  }
}
