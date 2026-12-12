import {
  rectUnion,
  rectsTouch,
  worldToTile,
  type AttributedDirtyRegion,
  type EditActor,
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
  "bannersetstyle",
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

/** An accumulated set of tiles that may have changed since it was last taken. */
interface RectBucket {
  full: boolean;
  rects: TileRect[];
}

interface ActorBucket extends RectBucket {
  actor: EditActor;
}

/** What the orchestrator has yet to be told about. */
const forOrchestrator: RectBucket = { full: false, rects: [] };
const actorBuckets = new Map<string, ActorBucket>();
/** What the plugin's own cache of placed track has yet to re-read. */
const forTrackCache: RectBucket = { full: true, rects: [] };
const REGIONS = [forOrchestrator, forTrackCache];

function addRectTo(region: RectBucket, rect: TileRect): void {
  if (region.full) return;
  let merged = rect;
  const rest: TileRect[] = [];
  for (const r of region.rects) {
    if (rectsTouch(r, merged)) {
      merged = rectUnion(r, merged);
    } else {
      rest.push(r);
    }
  }
  rest.push(merged);
  region.rects = rest.length > MAX_RECTS ? [rest.reduce(rectUnion)] : rest;
}

function actorKey(actor: EditActor): string {
  return `${actor.kind}:${actor.id}`;
}

function getActorBucket(actor: EditActor): ActorBucket {
  const key = actorKey(actor);
  let bucket = actorBuckets.get(key);
  if (!bucket) {
    bucket = { actor, full: false, rects: [] };
    actorBuckets.set(key, bucket);
  } else {
    bucket.actor = actor;
  }
  return bucket;
}

function addRect(rect: TileRect, actor?: EditActor): void {
  for (const region of REGIONS) addRectTo(region, rect);
  if (actor) addRectTo(getActorBucket(actor), rect);
}

function take(region: RectBucket): MapDirtyPayload | null {
  if (!region.full && region.rects.length === 0) {
    return null;
  }
  const payload: MapDirtyPayload = { full: region.full, rects: region.rects };
  region.full = false;
  region.rects = [];
  return payload;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && isFinite(v);
}

export function noteActionExecuted(
  action: string,
  args: Record<string, unknown>,
  ok: boolean,
  actor?: EditActor,
): void {
  if (!ok) {
    return;
  }
  if (UNBOUNDED_ACTIONS.has(action)) {
    for (const region of REGIONS) {
      region.full = true;
      region.rects = [];
    }
    if (actor) {
      const bucket = getActorBucket(actor);
      bucket.full = true;
      bucket.rects = [];
    }
    return;
  }
  if (isNum(args.x1) && isNum(args.y1) && isNum(args.x2) && isNum(args.y2)) {
    addRect(
      {
        x0: worldToTile(Math.min(args.x1, args.x2)) - RANGE_PAD_TILES,
        y0: worldToTile(Math.min(args.y1, args.y2)) - RANGE_PAD_TILES,
        x1: worldToTile(Math.max(args.x1, args.x2)) + RANGE_PAD_TILES,
        y1: worldToTile(Math.max(args.y1, args.y2)) + RANGE_PAD_TILES,
      },
      actor,
    );
    return;
  }
  // Staff patrol areas and peep pickups carry x/y but never alter tiles.
  if (action.indexOf("staff") === 0 || action.indexOf("peep") === 0 || action.indexOf("guest") === 0) {
    return;
  }
  if (isNum(args.x) && isNum(args.y)) {
    const tx = worldToTile(args.x);
    const ty = worldToTile(args.y);
    addRect(
      {
        x0: tx - POINT_PAD_TILES,
        y0: ty - POINT_PAD_TILES,
        x1: tx + POINT_PAD_TILES,
        y1: ty + POINT_PAD_TILES,
      },
      actor,
    );
  }
}

export function markAllDirty(): void {
  for (const region of REGIONS) {
    region.full = true;
    region.rects = [];
  }
  for (const bucket of actorBuckets.values()) {
    bucket.full = true;
    bucket.rects = [];
  }
}

/** Returns and clears the region the orchestrator has not heard about, or null when nothing changed. */
export function takeDirty(): MapDirtyPayload | null {
  const payload = take(forOrchestrator);
  if (!payload) {
    actorBuckets.clear();
    return null;
  }
  if (actorBuckets.size > 0) {
    const actors: EditActor[] = [];
    const attributed: AttributedDirtyRegion[] = [];
    for (const bucket of actorBuckets.values()) {
      if (!bucket.full && bucket.rects.length === 0) continue;
      actors.push(bucket.actor);
      attributed.push({
        actor: bucket.actor,
        full: bucket.full,
        rects: bucket.rects,
      });
    }
    actorBuckets.clear();
    if (actors.length > 0) {
      payload.actors = actors;
      payload.attributed = attributed;
    }
  }
  return payload;
}

/** Returns and clears the region changed since the track cache last read the map, or null when nothing changed. */
export function takeTrackDirty(): MapDirtyPayload | null {
  return take(forTrackCache);
}
