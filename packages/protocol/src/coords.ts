/**
 * Coordinate spaces shared by the plugin and the orchestrator.
 *
 * - **Tile** coordinates index map tiles (`0 .. mapSize - 1`).
 * - **World** coordinates are OpenRCT2 `CoordsXY` units: 32 per tile horizontally.
 * - **Z** is always in OpenRCT2 world Z units (8 per height step, 16 per land step)
 *   in both spaces; there is no separate "tile Z".
 *
 * The types are structural aliases (TypeScript cannot tell them apart), so the
 * rule is by name: a field or parameter typed `TileXY` holds tile indices, one
 * typed `WorldXY` / `WorldXYZ` holds world units. Convert with the helpers below
 * instead of writing `* 32` inline.
 */

export const TILE_SIZE = 32;
/** One engine height unit (`kCoordsZStep`), in world Z units. */
export const HEIGHT_UNIT_Z = 8;
/** Height of one land step / footpath slope rise, in world Z units. */
export const LAND_STEP_Z = 16;
/** Vertical clearance a footpath or track piece occupies, in world Z units. */
export const CLEARANCE_Z = 32;
/** Height of a ride entrance or exit hut (`kRideEntranceHeight`, 7 * `kCoordsZStep`). */
export const RIDE_ENTRANCE_HEIGHT_Z = 56;
/** Highest a hut is planned above the ground it stands on. */
export const MAX_HUT_HEIGHT_Z = 64;

export interface TileXY {
  x: number;
  y: number;
}

export interface WorldXY {
  x: number;
  y: number;
}

export interface WorldXYZ extends WorldXY {
  z: number;
}

/** Inclusive tile rectangle. */
export interface TileRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** World coordinate of a tile's origin corner. */
export function tileToWorld(tile: number): number {
  return tile * TILE_SIZE;
}

/** Tile index containing a world coordinate. */
export function worldToTile(world: number): number {
  return Math.floor(world / TILE_SIZE);
}

export function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

/** `tileKey` for a point. */
export function pointKey(p: TileXY): string {
  return tileKey(p.x, p.y);
}

export function manhattan(a: TileXY, b: TileXY): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/**
 * The four cardinal directions in OpenRCT2 numbering, as tile steps.
 * `dir` 0 = -X (west), 1 = +Y (south), 2 = +X (east), 3 = -Y (north).
 */
export const DIR_DELTAS: ReadonlyArray<{ dx: number; dy: number; dir: number }> = [
  { dx: -1, dy: 0, dir: 0 },
  { dx: 0, dy: 1, dir: 1 },
  { dx: 1, dy: 0, dir: 2 },
  { dx: 0, dy: -1, dir: 3 },
];

export function dirDelta(dir: number): { dx: number; dy: number; dir: number } {
  return DIR_DELTAS[dir & 3];
}

export function reverseDir(dir: number): number {
  return (dir + 2) & 3;
}

/**
 * Rotates an offset by `dir` quarter turns using OpenRCT2's `CoordsXY::Rotate`
 * convention. Works for tile offsets and world offsets alike.
 */
export function rotateXY(x: number, y: number, dir: number): { x: number; y: number } {
  switch (dir & 3) {
    case 1:
      return { x: y, y: -x };
    case 2:
      return { x: -x, y: -y };
    case 3:
      return { x: -y, y: x };
    default:
      return { x, y };
  }
}

export function rectUnion(a: TileRect, b: TileRect): TileRect {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

export function rectsTouch(a: TileRect, b: TileRect): boolean {
  return a.x0 <= b.x1 + 1 && b.x0 <= a.x1 + 1 && a.y0 <= b.y1 + 1 && b.y0 <= a.y1 + 1;
}

export function rectArea(r: TileRect): number {
  return Math.max(0, r.x1 - r.x0 + 1) * Math.max(0, r.y1 - r.y0 + 1);
}

/** Bounding rectangle of a set of tiles, optionally padded; null when empty. */
export function boundsOfTiles(tiles: Iterable<TileXY>, pad = 0): TileRect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const t of tiles) {
    if (t.x < x0) x0 = t.x;
    if (t.y < y0) y0 = t.y;
    if (t.x > x1) x1 = t.x;
    if (t.y > y1) y1 = t.y;
  }
  if (!Number.isFinite(x0)) return null;
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}
