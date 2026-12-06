import {
  rectUnion,
  rectsTouch,
  worldToTile,
  type MapDirtyPayload,
  type TileRect,
} from "@neuro-coaster/protocol";

/**
 * Tracks which tiles may have changed, from every successfully executed
 * `GameAction` regardless of who issued it (this orchestrator, a second AI
 * player, or a human clicking in the GUI). The orchestrator re-reads only the
 * reported rectangles instead of polling the whole map.
 */

/** Actions whose effect on the map cannot be bounded from their arguments. */
const UNBOUNDED_ACTIONS = new Set([
  "ridedemolish",
  "trackdesign",
  "mapchangesize",
  "loadorquit",
  "cheatset",
  "landsetrights",
  "landbuyrights",
]);

/** Padding around a point action: covers the largest multi-tile track/scenery pieces. */
const POINT_PAD_TILES = 6;
/** Padding around a range action: smoothing and edge slopes spill one tile outward. */
const RANGE_PAD_TILES = 2;
const MAX_RECTS = 12;

let pendingFull = false;
let pendingRects: TileRect[] = [];

function addRect(rect: TileRect): void {
  let merged = rect;
  const rest: TileRect[] = [];
  for (const r of pendingRects) {
    if (rectsTouch(r, merged)) {
      merged = rectUnion(r, merged);
    } else {
      rest.push(r);
    }
  }
  rest.push(merged);
  pendingRects = rest.length > MAX_RECTS ? [rest.reduce(rectUnion)] : rest;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && isFinite(v);
}

export function noteActionExecuted(action: string, args: Record<string, unknown>, ok: boolean): void {
  if (!ok || pendingFull) {
    return;
  }
  if (UNBOUNDED_ACTIONS.has(action)) {
    markAllDirty();
    return;
  }
  if (isNum(args.x1) && isNum(args.y1) && isNum(args.x2) && isNum(args.y2)) {
    addRect({
      x0: worldToTile(Math.min(args.x1, args.x2)) - RANGE_PAD_TILES,
      y0: worldToTile(Math.min(args.y1, args.y2)) - RANGE_PAD_TILES,
      x1: worldToTile(Math.max(args.x1, args.x2)) + RANGE_PAD_TILES,
      y1: worldToTile(Math.max(args.y1, args.y2)) + RANGE_PAD_TILES,
    });
    return;
  }
  // Staff patrol areas and peep pickups carry x/y but never alter tiles.
  if (action.indexOf("staff") === 0 || action.indexOf("peep") === 0 || action.indexOf("guest") === 0) {
    return;
  }
  if (isNum(args.x) && isNum(args.y)) {
    const tx = worldToTile(args.x);
    const ty = worldToTile(args.y);
    addRect({
      x0: tx - POINT_PAD_TILES,
      y0: ty - POINT_PAD_TILES,
      x1: tx + POINT_PAD_TILES,
      y1: ty + POINT_PAD_TILES,
    });
  }
}

export function markAllDirty(): void {
  pendingFull = true;
  pendingRects = [];
}

/** Returns and clears the accumulated dirty region, or null when nothing changed. */
export function takeDirty(): MapDirtyPayload | null {
  if (!pendingFull && pendingRects.length === 0) {
    return null;
  }
  const payload: MapDirtyPayload = { full: pendingFull, rects: pendingRects };
  pendingFull = false;
  pendingRects = [];
  return payload;
}
