import type { GetMapTilesResult, TileSummary } from "@neuro-coaster/protocol";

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

export const DIR_DELTAS: ReadonlyArray<{ dx: number; dy: number; dir: number }> = [
  { dx: -1, dy: 0, dir: 0 }, // West
  { dx: 0, dy: 1, dir: 1 },  // South
  { dx: 1, dy: 0, dir: 2 },  // East
  { dx: 0, dy: -1, dir: 3 }, // North
];

/**
 * Pure, offline-testable grid representation of the RCT2 map.
 * Coordinates `x` and `y` are tile indices (`0 .. width - 1`).
 */
export class TileGrid {
  readonly width: number;
  readonly height: number;
  private readonly tiles: TileSummary[];
  private readonly extraReachableKeys?: Set<string>;
  private cachedReachablePaths: TileSummary[] | null = null;
  private cachedOwnedBounds: TileBounds | null | undefined = undefined;

  constructor(
    width: number,
    height: number,
    tiles: TileSummary[],
    extraReachableKeys?: Set<string>,
  ) {
    this.width = width;
    this.height = height;
    this.tiles = tiles;
    this.extraReachableKeys = extraReachableKeys ? new Set(extraReachableKeys) : undefined;
  }

  static fromMapResult(res: GetMapTilesResult): TileGrid {
    const gridTiles: TileSummary[] = new Array(res.mapWidth * res.mapHeight);
    for (const t of res.tiles) {
      gridTiles[t.y * res.mapWidth + t.x] = t;
    }
    return new TileGrid(res.mapWidth, res.mapHeight, gridTiles);
  }

  inBounds(tx: number, ty: number): boolean {
    return tx >= 0 && ty >= 0 && tx < this.width && ty < this.height;
  }

  get(tx: number, ty: number): TileSummary | undefined {
    if (!this.inBounds(tx, ty)) return undefined;
    return this.tiles[ty * this.width + tx];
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
    if (!t || !t.owned || t.waterHeight > 0) return false;
    if (t.hasPath || t.hasTrack || t.hasEntrance) return false;
    if (!allowScenery && t.hasScenery) return false;
    return true;
  }

  hasWallBetween(tx: number, ty: number, dir: number): boolean {
    const d = dir & 3;
    const delta = DIR_DELTAS.find((x) => x.dir === d);
    if (!delta) return false;
    const tileA = this.get(tx, ty);
    if (tileA && ((tileA.wallEdges ?? 0) & (1 << d)) !== 0) {
      return true;
    }
    const tileB = this.get(tx + delta.dx, ty + delta.dy);
    const rev = (d + 2) & 3;
    if (tileB && ((tileB.wallEdges ?? 0) & (1 << rev)) !== 0) {
      return true;
    }
    return false;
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
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const t of this.tiles) {
      if (!t || !t.owned) continue;
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.y > maxY) maxY = t.y;
    }
    this.cachedOwnedBounds =
      Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null;
    return this.cachedOwnedBounds;
  }

  getActiveParkBounds(paddingTiles = 10): TileBounds | null {
    const owned = this.getOwnedBounds();
    if (!owned) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const p of this.getReachablePathTiles()) {
      if (!p.owned) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    for (const t of this.tiles) {
      if (!t || !t.owned) continue;
      if (!t.hasTrack && !t.hasEntrance) continue;
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.y > maxY) maxY = t.y;
    }

    if (!Number.isFinite(minX)) {
      return owned;
    }
    return {
      minX: Math.max(owned.minX, minX - paddingTiles),
      maxX: Math.min(owned.maxX, maxX + paddingTiles),
      minY: Math.max(owned.minY, minY - paddingTiles),
      maxY: Math.min(owned.maxY, maxY + paddingTiles),
    };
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
  getReachablePathTiles(): TileSummary[] {
    if (this.cachedReachablePaths) {
      return this.cachedReachablePaths;
    }

    const parkEntrances: TileSummary[] = [];
    const allRegular: TileSummary[] = [];
    for (const t of this.tiles) {
      if (!t) continue;
      if (t.isParkEntrance) parkEntrances.push(t);
      if (t.hasPath && !t.pathIsQueue) allRegular.push(t);
    }

    if (parkEntrances.length === 0) {
      this.cachedReachablePaths = allRegular;
      return allRegular;
    }

    const visited = new Set<string>();
    const queue: TileSummary[] = [];
    const enqueue = (t: TileSummary): void => {
      const k = `${t.x},${t.y}`;
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(t);
      }
    };

    for (const pe of parkEntrances) {
      if (pe.hasPath && !pe.pathIsQueue) {
        enqueue(pe);
      }
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (this.hasWallBetween(pe.x, pe.y, dir)) continue;
        const nb = this.get(pe.x + dx, pe.y + dy);
        if (!nb || !nb.hasPath || nb.pathIsQueue) continue;
        const revDir = (dir + 2) & 3;
        if (nb.pathEdges === 0 || (nb.pathEdges & (1 << revDir)) !== 0) {
          enqueue(nb);
        }
      }
    }

    if (this.extraReachableKeys) {
      for (const t of allRegular) {
        if (this.extraReachableKeys.has(`${t.x},${t.y}`)) {
          enqueue(t);
        }
      }
    }

    const reachable: TileSummary[] = [];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      reachable.push(cur);
      const curKey = `${cur.x},${cur.y}`;
      const curIsExtra = Boolean(this.extraReachableKeys?.has(curKey));

      for (const { dx, dy, dir } of DIR_DELTAS) {
        const nb = this.get(cur.x + dx, cur.y + dy);
        if (!nb || !nb.hasPath || nb.pathIsQueue) continue;

        const nbKey = `${nb.x},${nb.y}`;
        if (visited.has(nbKey)) continue;

        const revDir = (dir + 2) & 3;
        const nbIsExtra = Boolean(this.extraReachableKeys?.has(nbKey));
        if (curIsExtra || nbIsExtra) {
          if (!this.hasWallBetween(cur.x, cur.y, dir)) {
            enqueue(nb);
          }
          continue;
        }
        // Trust reciprocal OpenRCT2 pathEdges on existing paths (already accounts for walls & archways).
        if ((cur.pathEdges & (1 << dir)) !== 0 && (nb.pathEdges & (1 << revDir)) !== 0) {
          enqueue(nb);
        }
      }
    }

    this.cachedReachablePaths = reachable;
    return reachable;
  }

  getAdjacentPaths(tx: number, ty: number): TileSummary[] {
    const out: TileSummary[] = [];
    for (const { dx, dy } of DIR_DELTAS) {
      const nb = this.get(tx + dx, ty + dy);
      if (nb && nb.hasPath) {
        out.push(nb);
      }
    }
    return out;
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
          if (t && t.hasPath && !t.pathIsQueue) {
            if (z === undefined || Math.abs(t.pathZ - z) <= 16) {
              regularNeighbors++;
            }
          }
        }
      }
      if (regularNeighbors === 3) {
        return true;
      }
    }
    return false;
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
      cloned[idx] = {
        ...prev,
        hasPath: true,
        pathZ: s.z,
        pathIsQueue: s.isQueue,
        pathSlopeDir: s.slopeDirection,
      };
      if (!s.isQueue) {
        nextExtra.add(`${s.x},${s.y}`);
      }
    }
    return new TileGrid(this.width, this.height, cloned, nextExtra);
  }
}
