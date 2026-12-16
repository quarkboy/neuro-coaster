import {
  CLEARANCE_Z,
  DIR_DELTAS,
  HEIGHT_UNIT_Z,
  LAND_STEP_Z,
  boundsOfTiles,
  decodeMapTiles,
  dirDelta,
  reverseDir,
  type ConstructionRules,
  type GetMapTilesResult,
  type PathLayer,
  type TileSpan,
  type TileSummary,
} from "@neuro-coaster/protocol";

/** Every path on a tile, lowest first. The lowest one's fields are on the tile itself. */
export function pathLayers(tile: TileSummary): PathLayer[] {
  return [tile, ...(tile.upperPaths ?? [])];
}

/** Identifies one path layer by its tile and height. */
export function deckKey(p: { x: number; y: number; pathZ: number }): string {
  return `${p.x},${p.y},${p.pathZ}`;
}

/** Height of a path's edge facing `dir`. A slope's high edge is one land step above its base. */
export function pathEdgeZ(p: PathLayer, dir: number): number {
  return p.pathZ + (p.pathSlopeDir === dir ? LAND_STEP_Z : 0);
}

export function pathEdgesMeet(a: PathLayer, b: PathLayer, dir: number): boolean {
  const reverse = reverseDir(dir);
  return !!(a.pathEdges & (1 << dir)) && !!(b.pathEdges & (1 << reverse)) &&
    pathEdgeZ(a, dir) === pathEdgeZ(b, reverse);
}

/** Floor height of a park entrance tile. */
export function gateZ(gate: TileSummary): number {
  return gate.spans?.find(s => s.kind === "entrance")?.baseZ ?? gate.surfaceZ;
}

// Banners restrict the outgoing edge of the path below the sign. The
// reciprocal edge on the neighbouring path stays available for the trip back.
export function guestEdgeOpen(tile: TileSummary, layer: PathLayer, dir: number) {
  return !tile.features?.some(f => f.type === "banner" && f.noEntry && f.direction === dir &&
    f.z > layer.pathZ && !pathLayers(tile).some(p => p.pathZ > layer.pathZ && p.pathZ <= f.z));
}

export interface SimulatedPathStep {
  x: number;
  y: number;
  z: number;
  isQueue: boolean;
  slopeDirection: number | null;
}

export interface TileBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const SLOPE_DIAGONAL_FLAG = 0x10;
/** The scenario's height limit, above the land (ConstructionClearance in OpenRCT2). */
const HEIGHT_CAP_Z = 18 * HEIGHT_UNIT_Z;
/** Construction rights allow building below ground, or from this far above it. */
export const RIGHTS_CLEARANCE_Z = 3 * HEIGHT_UNIT_Z;

/** Object collisions only. Callers check land, water and ownership separately. */
export function volumeFree(tile: TileSummary, lowZ: number, highZ: number): boolean {
  for (const span of tile.spans ?? []) {
    if (span.kind !== "wall" && lowZ < span.clearanceZ && highZ > span.baseZ) return false;
  }
  return true;
}

/** Highest point of the land surface on a tile (accounts for single and double slopes). */
export function groundTopZ(t: TileSummary): number {
  if ((t.slope & SLOPE_DIAGONAL_FLAG) !== 0) return t.surfaceZ + 2 * LAND_STEP_Z;
  return t.slope !== 0 ? t.surfaceZ + LAND_STEP_Z : t.surfaceZ;
}

/**
 * True when water stands on the tile. A water level at or below the land is
 * not water anyone can see, skim or drain, so it does not count.
 */
export function hasWater(t: TileSummary): boolean {
  return t.waterHeight > t.surfaceZ;
}

/**
 * Classify one clearance envelope. Only the land base can provide a complete
 * roof. Water and the raised corners of a slope never add usable cover.
 * Surface ramps and docks can supply their own legal floor.
 */
export function terrainBand(tile: TileSummary, lowZ: number, highZ: number, floor = effectiveGroundZ(tile)) {
  if (lowZ < 16 || highZ <= lowZ) return "blocked";
  if (highZ <= tile.surfaceZ) return "underground";
  return lowZ >= floor ? "surface" : "blocked";
}

/** Lowest Z something can be built at on a tile: above the land and one step above any water. */
export function effectiveGroundZ(t: TileSummary): number {
  const top = groundTopZ(t);
  return t.waterHeight > 0 && t.waterHeight + LAND_STEP_Z > top ? t.waterHeight + LAND_STEP_Z : top;
}

/**
 * Pure, offline-testable grid representation of the RCT2 map.
 * Coordinates `x` and `y` are tile indices (`0 .. width - 1`).
 */
export class TileGrid {
  readonly width: number;
  readonly height: number;
  readonly construction?: ConstructionRules;
  private readonly tiles: TileSummary[];
  private readonly extraReachableKeys?: Set<string>;
  private cachedReachablePaths: TileSummary[] | null = null;
  private cachedOwnedBounds: TileBounds | null | undefined = undefined;

  constructor(
    width: number,
    height: number,
    tiles: TileSummary[],
    extraReachableKeys?: Set<string>,
    construction?: ConstructionRules,
  ) {
    this.construction = construction;
    this.width = width;
    this.height = height;
    this.tiles = tiles;
    this.extraReachableKeys = extraReachableKeys ? new Set(extraReachableKeys) : undefined;
  }

  /** Builds a grid from one or more wire rectangles (e.g. the row bands of a full load). */
  static fromMapResult(...parts: GetMapTilesResult[]): TileGrid {
    const first = parts[0];
    if (!first) {
      throw new Error("TileGrid.fromMapResult needs at least one map rectangle");
    }
    const grid = new TileGrid(first.mapWidth, first.mapHeight, new Array(first.mapWidth * first.mapHeight), undefined, first.construction);
    for (const part of parts) {
      grid.applyTiles(decodeMapTiles(part));
    }
    return grid;
  }

  /** Overwrites the given tiles in place and drops derived caches. */
  applyTiles(tiles: TileSummary[]): void {
    for (const t of tiles) {
      if (!this.inBounds(t.x, t.y)) continue;
      this.tiles[t.y * this.width + t.x] = t;
    }
    this.cachedReachablePaths = null;
    this.cachedOwnedBounds = undefined;
  }

  /** Stacked non-surface elements on a tile with their Z extents (empty when none or unknown). */
  spansAt(tx: number, ty: number): readonly TileSpan[] {
    return this.get(tx, ty)?.spans ?? [];
  }

  /**
   * True when nothing stacked on the tile overlaps `[lowZ, highZ)` and the span
   * sits above ground/water. This is the 3D counterpart of `isClearForBuilding`.
   */
  isZRangeFree(tx: number, ty: number, lowZ: number, highZ: number): boolean {
    const t = this.get(tx, ty);
    if (!t) return false;
    if (!this.permits(t, lowZ, highZ) || lowZ < t.surfaceZ || lowZ < t.waterHeight) return false;
    return volumeFree(t, lowZ, highZ);
  }

  inBounds(tx: number, ty: number): boolean {
    return tx >= 0 && ty >= 0 && tx < this.width && ty < this.height;
  }

  get(tx: number, ty: number): TileSummary | undefined {
    if (!this.inBounds(tx, ty)) return undefined;
    return this.tiles[ty * this.width + tx];
  }

  /** MapIsLocationOwned checks the base. ConstructionClearance checks the top against local land. */
  permits(tile: TileSummary, baseZ: number, clearanceZ: number): boolean {
    if (this.construction?.heightCap && clearanceZ > tile.surfaceZ + HEIGHT_CAP_Z) return false;
    return tile.owned || (tile.hasRights && (baseZ < tile.surfaceZ || baseZ >= tile.surfaceZ + RIGHTS_CLEARANCE_Z));
  }

  isOwned(tx: number, ty: number): boolean {
    return Boolean(this.get(tx, ty)?.owned);
  }

  isFlatSurface(tx: number, ty: number): boolean {
    const t = this.get(tx, ty);
    return Boolean(t && t.slope === 0 && t.waterHeight === 0);
  }

  isClearForBuilding(tx: number, ty: number, allowScenery = true): boolean {
    const t = this.get(tx, ty);
    return !!t && !t.waterHeight && this.isClearForDeck(tx, ty, allowScenery);
  }

  /** Elevated buildings still need ownership and clear space. Callers check deck height and supports. */
  isClearForDeck(tx: number, ty: number, allowScenery = true): boolean {
    const t = this.get(tx, ty);
    if (!t?.owned || t.isParkEntrance) return false;
    if (t.hasPath || t.hasTrack || t.hasEntrance) return false;
    if (!allowScenery && t.hasScenery) return false;
    return true;
  }

  hasWallBetween(tx: number, ty: number, dir: number, edgeZ?: number): boolean {
    const { dx, dy, dir: side } = dirDelta(dir);
    // The compact edge mask describes the lowest path or the surface.
    // When routing at another level, check the actual wall on this edge.
    const blocks = (t: TileSummary | undefined, edge: number) => {
      if (!t) return false;
      if (edgeZ === undefined || !t.walls?.length) return !!((t.wallEdges ?? 0) & (1 << edge));
      return t.walls.some(w => w.direction === edge && w.z < edgeZ + CLEARANCE_Z &&
        (w.z >= edgeZ || !t.spans || t.spans.some(s =>
          s.kind === "wall" && s.baseZ === w.z && s.clearanceZ > edgeZ)));
    };
    return blocks(this.get(tx, ty), side) || blocks(this.get(tx + dx, ty + dy), reverseDir(side));
  }

  getParkEntranceTile(): TileSummary | null {
    for (const t of this.tiles) {
      if (t?.isParkEntrance) return t;
    }
    return null;
  }

  getOwnedBounds(): TileBounds | null {
    if (this.cachedOwnedBounds !== undefined) {
      return this.cachedOwnedBounds;
    }
    const r = boundsOfTiles(this.tiles.filter((t) => t?.owned));
    this.cachedOwnedBounds = r && { minX: r.x0, maxX: r.x1, minY: r.y0, maxY: r.y1 };
    return this.cachedOwnedBounds;
  }

  getActiveParkBounds(paddingTiles = 10): TileBounds | null {
    const owned = this.getOwnedBounds();
    if (!owned) return null;
    const used = boundsOfTiles([
      ...this.getReachablePathTiles().filter((p) => p.owned),
      ...this.tiles.filter((t) => t?.owned && (t.hasTrack || t.hasEntrance)),
    ], paddingTiles);
    if (!used) return owned;
    return {
      minX: Math.max(owned.minX, used.x0),
      maxX: Math.min(owned.maxX, used.x1),
      minY: Math.max(owned.minY, used.y0),
      maxY: Math.min(owned.maxY, used.y1),
    };
  }

  /** Continue the public approach through the middle of a three-tile gate. */
  *gateStarts() {
    for (const gate of this.tiles) {
      if (!gate?.isParkEntrance) continue;
      const { x, y } = gate;
      const z = gateZ(gate);
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (!this.get(x + dy, y + dx)?.isParkEntrance || !this.get(x - dy, y - dx)?.isParkEntrance) continue;
        const approach = this.get(x - dx, y - dy);
        if (!approach?.hasPath || approach.pathIsQueue || !(approach.pathEdges & (1 << dir)) ||
            pathEdgeZ(approach, dir) !== z) continue;
        if (this.get(x + dx, y + dy)?.owned) yield { x, y, z, dx, dy, dir };
      }
    }
  }

  getPathTiles(): TileSummary[] {
    const out: TileSummary[] = [];
    for (const t of this.tiles) {
      if (t && t.hasPath) out.push(t);
    }
    return out;
  }

  /**
   * Returns regular (non-queue) footpath tiles connected to the park entrance via
   * unobstructed `pathEdges`. Falls back to all regular paths on synthetic grids
   * with no park entrance tile.
   */
  getReachablePathTiles(ignoreBanners = false): TileSummary[] {
    if (!ignoreBanners && this.cachedReachablePaths) {
      return this.cachedReachablePaths;
    }

    // The lowest deck can be a queue in a tunnel. Walk the actual
    // connected decks so it cannot hide or falsely connect the midway above.
    const entrances: TileSummary[] = [];
    const levels = new Map<number, TileSummary[]>();
    const allRegular: TileSummary[] = [];
    for (const t of this.tiles) {
      if (!t) continue;
      if (t.isParkEntrance) entrances.push(t);
      if (!t.hasPath) continue;
      const paths = t.pathIsQueue ? [] : [t];
      for (const layer of t.upperPaths ?? []) {
        if (!layer.pathIsQueue) paths.push({
          ...t, queueRideId: undefined, queueStation: undefined, pathAdditionIndex: undefined,
          pathHasBin: false, pathHasAddition: false, pathAdditionBroken: false, ...layer,
        });
      }
      if (paths.length) {
        levels.set(t.y * this.width + t.x, paths);
        allRegular.push(...paths);
      }
    }
    if (!entrances.length) {
      this.cachedReachablePaths = allRegular;
      return allRegular;
    }

    const at = (x: number, y: number) => this.inBounds(x, y) ? levels.get(y * this.width + x) ?? [] : [];
    const visited = new Set<TileSummary>();
    const reachable: TileSummary[] = [];
    const enqueue = (t: TileSummary) => {
      if (visited.has(t)) return;
      visited.add(t);
      reachable.push(t);
    };
    for (const pe of entrances) {
      if (pe.hasPath && !pe.pathIsQueue) enqueue(pe);
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (this.hasWallBetween(pe.x, pe.y, dir)) continue;
        const revDir = reverseDir(dir);
        for (const nb of at(pe.x + dx, pe.y + dy)) {
          if (pathEdgeZ(nb, revDir) === (pe.hasPath ? pe.pathZ : gateZ(pe)) &&
              (nb.pathEdges === 0 || (nb.pathEdges & (1 << revDir)))) enqueue(nb);
        }
      }
    }
    const extra = (t: TileSummary) => this.extraReachableKeys?.has(deckKey(t));
    if (this.extraReachableKeys) {
      for (const t of allRegular) if (extra(t)) enqueue(t);
    }
    for (let head = 0; head < reachable.length; head++) {
      const cur = reachable[head]!;
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (!ignoreBanners && !guestEdgeOpen(this.get(cur.x, cur.y)!, cur, dir)) continue;
        for (const nb of at(cur.x + dx, cur.y + dy)) {
          if (visited.has(nb)) continue;
          if (extra(cur) || extra(nb)) {
            const edgeZ = pathEdgeZ(cur, dir);
            if (!this.hasWallBetween(cur.x, cur.y, dir, edgeZ) && edgeZ === pathEdgeZ(nb, reverseDir(dir))) enqueue(nb);
          } else if (pathEdgesMeet(cur, nb, dir)) enqueue(nb);
        }
      }
    }

    if (!ignoreBanners) this.cachedReachablePaths = reachable;
    return reachable;
  }

  /**
   * Returns true if placing a regular (non-queue) footpath at (tx, ty)
   * would complete any 2x2 block of regular footpaths (which degrades RCT2 guest pathfinding).
   */
  wouldCreateWidePath(tx: number, ty: number, z?: number): boolean {
    const offsets = [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
    ] as const;

    for (const [ox, oy] of offsets) {
      let regularNeighbors = 0;
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const cx = tx + ox + dx;
          const cy = ty + oy + dy;
          if (cx === tx && cy === ty) continue;
          const t = this.get(cx, cy);
          if (!t?.hasPath) continue;
          const regular = (p: PathLayer) => !p.pathIsQueue && (z === undefined || Math.abs(p.pathZ - z) <= LAND_STEP_Z);
          if (regular(t) || t.upperPaths?.some(regular)) regularNeighbors++;
        }
      }
      if (regularNeighbors === 3) {
        return true;
      }
    }
    return false;
  }

  withoutPaths(remove: TileSummary[]): TileGrid {
    const tiles = this.tiles.slice();
    for (const t of remove) {
      tiles[t.y * this.width + t.x] = {
        ...t, hasPath: false, pathEdges: 0, pathSlopeDir: null,
        spans: t.spans?.filter(s => s.kind !== "path"),
      };
    }
    return new TileGrid(this.width, this.height, tiles, undefined, this.construction);
  }

  /**
   * Returns a cloned TileGrid with planned footpath/queue steps overlaid so subsequent
   * planning passes (e.g. exit path after queue) respect newly claimed tiles.
   */
  withSimulatedPaths(steps: SimulatedPathStep[]): TileGrid {
    const cloned = this.tiles.map((t) => (t ? { ...t } : t));
    const nextExtra = new Set(this.extraReachableKeys);
    for (const s of steps) {
      if (!this.inBounds(s.x, s.y)) continue;
      const idx = s.y * this.width + s.x;
      const prev = cloned[idx];
      if (!prev) continue;
      // Mirror the plugin's lowest-path summary and keep every deck's
      // clearance so a later station can still route underneath a bridge.
      const spans: TileSpan[] = [...(prev.spans ?? []), {
        kind: "path", baseZ: s.z,
        clearanceZ: s.z + CLEARANCE_Z + (s.slopeDirection === null ? 0 : LAND_STEP_Z),
      }];
      const layer = { pathZ: s.z, pathIsQueue: s.isQueue, pathSlopeDir: s.slopeDirection, pathEdges: 0 };
      if (prev.hasPath && prev.pathZ < s.z) {
        cloned[idx] = { ...prev, spans, upperPaths: [...(prev.upperPaths ?? []), layer] };
      } else if (prev.hasPath && prev.pathZ > s.z) {
        const { pathZ, pathEdges, pathSlopeDir, pathIsQueue, queueRideId, queueStation, pathAdditionIndex, pathHasAddition,
          pathHasBin, pathAdditionBroken, ...rest } = prev;
        const upper = { pathZ, pathEdges, pathSlopeDir, pathIsQueue, queueRideId, queueStation, pathAdditionIndex, pathHasAddition,
          pathHasBin, pathAdditionBroken };
        cloned[idx] = { ...rest, ...layer, spans, upperPaths: [upper, ...(prev.upperPaths ?? [])] };
      } else {
        cloned[idx] = { ...prev, ...layer, spans, hasPath: true };
      }
      if (!s.isQueue) {
        nextExtra.add(deckKey({ x: s.x, y: s.y, pathZ: s.z }));
      }
    }
    return new TileGrid(this.width, this.height, cloned, nextExtra, this.construction);
  }
}
