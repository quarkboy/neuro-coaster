import { SmallSceneryFlag as F } from "./openrct2.ts";
import type { TileSummary } from "./state.ts";

function rotate(mask: number, amount: number): number {
  const n = amount & 3;
  return ((mask << n) | (mask >> (4 - n))) & 15;
}

/** SmallSceneryPlaceAction normalizes the clicked corner before rotating collision bits. */
export function sceneryShape(flags: number, direction: number, quadrant: number) {
  const full = !!(flags & F.FULL_TILE);
  const diagonal = !!(flags & F.DIAGONAL);
  if ((full || !diagonal) && (diagonal || (flags & (F.HALF_TILE | F.THREE_QUARTERS)))) quadrant = 0;
  let mask = full ? 15 : 1 << (quadrant ^ 2);
  if (flags & F.HALF_TILE) mask = rotate(3, (quadrant ^ 2) + direction);
  else if (full && diagonal) mask = flags & F.THREE_QUARTERS
    ? rotate(11, (quadrant ^ 2) + direction) : rotate(10, quadrant + direction);
  return { mask, quadrant };
}

/** TileElementHeight sampled at the tile centre or one of SceneryQuadrantOffsets. */
export function sceneryGround(t: Pick<TileSummary, "surfaceZ" | "slope">, full: boolean, quadrant: number) {
  const x = full ? 16 : quadrant < 2 ? 8 : 24;
  const y = full ? 16 : quadrant === 1 || quadrant === 2 ? 24 : 8;
  const n = x + y - 32, e = x - y;
  const s = t.slope & 15;
  const up = [0, n, e, x, -n, Math.abs(n), 32 - y, e, -e, y, Math.abs(e), n, 32 - x, -e, -n, 0][s]!;
  const down = s === 7 || s === 11 || s === 13 || s === 14;
  return t.surfaceZ + (down ? 16 + ((t.slope & 16) ? up : Math.min(0, up)) / 2 : Math.max(0, up) / 2);
}
