import {
  HEIGHT_UNIT_Z, SmallSceneryFlag as F, rotateXY, sceneryGround, sceneryShape, worldToTile,
  type LoadedObjectSummary, type TileSpan, type TileSummary, type TileXY,
} from "@neuro-coaster/protocol";

export const DECORATE_PLACEMENTS = ["auto", "ground", "under", "above", "water", "stacked"] as const;
export type DecoratePlacement = (typeof DECORATE_PLACEMENTS)[number];

export interface SceneryLevel {
  /** Zero lets OpenRCT2 sample the slope per quadrant. */
  z: number;
  ceiling?: number;
  floorMask?: number;
  overhead?: boolean;
}

/** Space an object takes up, in whole height units. */
export function sceneryHeight(obj: LoadedObjectSummary) {
  return Math.max(1, Math.ceil((obj.height ?? 0) / HEIGHT_UNIT_Z)) * HEIGHT_UNIT_Z;
}

/** How many quarters of a tile an occupancy mask covers. */
export function quartersUsed(mask: number) {
  return [1, 2, 4, 8].filter(bit => bit & mask).length;
}

/** Tiles covered by large scenery whose first tile stands at `at`. */
export function largeSceneryTiles(obj: LoadedObjectSummary, at: TileXY, direction: number): TileXY[] {
  return (obj.footprint ?? []).map(t => {
    const off = rotateXY(worldToTile(t.x), worldToTile(t.y), direction);
    return { x: at.x + off.x, y: at.y + off.y };
  });
}

export function isPlatform(obj: LoadedObjectSummary) {
  const flags = obj.flags ?? 0;
  return !!(flags & F.SUPPORTS_ABOVE) && !!(flags & F.IS_STACKABLE) &&
    sceneryShape(flags, 0, 0).mask === 15 && !(flags & F.CAN_WITHER);
}

/** Select a real construction surface, without bypassing any engine support checks. */
export function sceneryLevel(t: TileSummary, placement: DecoratePlacement, platforms: Set<number>): SceneryLevel | undefined {
  const spans = t.spans ?? [];
  if ((t.hasPath && !spans.some(s => s.kind === "path")) || (t.hasTrack && !spans.some(s => s.kind === "track"))) return;
  const deck = spans.filter(s => s.kind === "path" || s.kind === "track");
  const water = t.waterHeight > t.surfaceZ;
  if (placement === "stacked") {
    if (water || t.slope || spans.length || t.hasScenery) return;
    return { z: 0 };
  }
  if (placement === "above") {
    const base = spans.filter(s => s.kind === "small_scenery" && s.object !== undefined && platforms.has(s.object))
      .sort((a, b) => b.clearanceZ - a.clearanceZ)[0];
    if (base) return { z: base.clearanceZ, floorMask: base.mask ?? 15 };
    if (!deck.length) return;
    return { z: Math.max(...deck.map(d => d.clearanceZ)), overhead: true };
  }
  if (placement === "ground" && (water || deck.length)) return;
  if (placement === "water" && !water) return;
  const ceiling = deck.filter(d => d.clearanceZ > Math.max(t.surfaceZ, t.waterHeight))
    .sort((a, b) => a.baseZ - b.baseZ)[0]?.baseZ;
  if (placement === "under" && ceiling === undefined) return;
  if (ceiling !== undefined && ceiling <= Math.max(t.surfaceZ, t.waterHeight)) return;
  if (water && placement === "auto") return; // Land plants do not belong in lakes.
  return { z: 0, ceiling };
}

export function overlap(a: TileSpan, b: TileSpan) {
  return a.baseZ < b.clearanceZ && b.baseZ < a.clearanceZ && !!((a.mask ?? 15) & (b.mask ?? 15));
}

/** Each distinct occupied volume is tried once, facing the viewing path first. */
export function* sceneryPoses(t: TileSummary, obj: LoadedObjectSummary, level: SceneryLevel,
  facing: number, occupied: readonly TileSpan[]) {
  const flags = obj.flags ?? 0;
  const full = !!(flags & F.FULL_TILE);
  if (level.z && !(flags & F.IS_STACKABLE)) return;
  if (level.overhead && !(flags & F.NO_SUPPORTS)) return;
  if (!level.z && t.slope && !t.waterHeight && (flags & F.REQUIRES_FLAT)) return;
  const seen = new Set<number>();
  for (let turn = 0; turn < 4; turn++) {
    const direction = (facing + turn) & 3;
    for (const offset of [0, 2, 1, 3]) {
      const { mask, quadrant } = sceneryShape(flags, direction, full ? 0 : (facing + offset) & 3);
      if (seen.has(mask)) continue;
      seen.add(mask);
      if (level.floorMask !== undefined && (mask & level.floorMask) !== mask) continue;
      const land = sceneryGround(t, full, quadrant);
      if (level.z === 0 && t.waterHeight > land && !(flags & F.IS_STACKABLE)) continue;
      const target = level.z || Math.max(land, t.waterHeight);
      const baseZ = Math.floor(target / HEIGHT_UNIT_Z) * HEIGHT_UNIT_Z;
      const clearanceZ = baseZ + sceneryHeight(obj);
      if (level.ceiling !== undefined && clearanceZ > level.ceiling) continue;
      const volume: TileSpan = { kind: "small_scenery", baseZ, clearanceZ, mask, object: obj.index };
      if (occupied.some(s => overlap(volume, s))) continue;
      yield { volume, quadrant, direction };
    }
  }
}
