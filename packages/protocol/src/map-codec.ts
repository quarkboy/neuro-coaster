import type { SceneryFeature, WallSummary, OwnedDecoration, PathLayer, TileSpan, TileSpanKind, TileSummary } from "./state.ts";

/**
 * Columnar wire format for map tiles.
 *
 * OpenRCT2 plugin sockets carry strings only, so the payload has to be JSON;
 * what makes it cheap is the shape. One object per tile costs ~230 bytes and a
 * QuickJS allocation per field; parallel number arrays cost ~15 bytes per tile
 * and stringify in a fraction of the time. All per-tile arrays are row-major
 * over the requested rectangle (`index = (y - y0) * width + (x - x0)`).
 */
export interface ConstructionRules {
  heightCap: boolean;
  landscapeLocked: boolean;
  landPrice: number;
  rightsPrice: number;
}

export interface MapTilesWire {
  construction?: ConstructionRules;
  mapWidth: number;
  mapHeight: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
  surfaceZ: number[];
  slope: number[];
  waterHeight: number[];
  /** Bitfield, see `TileFlag`. */
  flags: number[];
  pathZ: number[];
  /** `pathEdges | (pathSlopeDir + 1) << 4 | wallEdges << 8` (slope 0 = flat path). */
  pathBits: number[];
  /** Flat quads `[tileIndex, kindCode, baseZ, clearanceZ, ...]` for every stacked element. */
  spans: number[];
  /** Triples of span index, collision mask and small scenery object (-1 when absent). */
  spanDetails?: number[];
  /** Sparse triples of tile index, base Z and path bits (bit 7 marks a queue). */
  upperPaths?: number[];
  /** Linked queue quads [tile index, base Z, ride, station]. */
  queues?: number[];
  /** Sparse quads [tile index, base Z, object index (-1 if unknown), addition flags]. */
  additions?: number[];
  /** Sparse pairs of tile index and small scenery object index. */
  smallScenery?: number[];
  features?: Array<[number, SceneryFeature]>;
  walls?: Array<[number, WallSummary]>;
  decorations?: Array<[number, OwnedDecoration]>;
}

export const TileFlag = {
  OWNED: 1,
  CONSTRUCTION_RIGHTS: 2,
  HAS_PATH: 4,
  PATH_IS_QUEUE: 8,
  HAS_TRACK: 16,
  HAS_SCENERY: 32,
  HAS_ENTRANCE: 64,
  PARK_ENTRANCE: 128,
  PATH_HAS_ADDITION: 256,
  PATH_ADDITION_BROKEN: 512,
  HAS_SMALL_SCENERY: 1024,
  PATH_HAS_BIN: 2048,
  LAND_FOR_SALE: 4096,
  RIGHTS_FOR_SALE: 8192,
} as const;

const SPAN_KINDS: readonly TileSpanKind[] = [
  "path",
  "track",
  "small_scenery",
  "large_scenery",
  "entrance",
  "wall",
  "banner",
];

export function spanKindCode(kind: TileSpanKind): number {
  return SPAN_KINDS.indexOf(kind);
}

export interface MapTilesHeader {
  construction?: ConstructionRules;
  mapWidth: number;
  mapHeight: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
}

/**
 * Incremental encoder: the plugin pushes tiles in row-major order straight
 * into the column arrays without building intermediate per-tile objects.
 */
export class MapTilesEncoder {
  private readonly wire: MapTilesWire;
  private index = 0;

  constructor(header: MapTilesHeader) {
    this.wire = {
      ...header,
      surfaceZ: [],
      slope: [],
      waterHeight: [],
      flags: [],
      pathZ: [],
      pathBits: [],
      spans: [],
    };
  }

  /** Records a stacked element on the tile about to be pushed. */
  span(kind: TileSpanKind, baseZ: number, clearanceZ: number, mask?: number, object?: number): void {
    if (mask !== undefined || object !== undefined) {
      (this.wire.spanDetails ??= []).push(this.wire.spans.length / 4, mask ?? 15, object ?? -1);
    }
    this.wire.spans.push(this.index, spanKindCode(kind), baseZ, clearanceZ);
  }

  feature(item: SceneryFeature): void {
    (this.wire.features ??= []).push([this.index, item]);
  }

  wall(item: WallSummary): void {
    (this.wire.walls ??= []).push([this.index, item]);
  }

  decoration(item: OwnedDecoration): void {
    (this.wire.decorations ??= []).push([this.index, item]);
  }

  smallScenery(object: number): void {
    (this.wire.smallScenery ??= []).push(this.index, object);
  }

  queue(z: number, ride: number, station: number): void {
    (this.wire.queues ??= []).push(this.index, z, ride, station);
  }

  addition(z: number, index: number | undefined, bin: boolean, broken: boolean): void {
    const flags = (bin ? TileFlag.PATH_HAS_BIN : 0) | (broken ? TileFlag.PATH_ADDITION_BROKEN : 0);
    (this.wire.additions ??= []).push(this.index, z, index ?? -1, flags);
  }

  upperPath(z: number, edges: number, slope: number | null, queue: boolean): void {
    const bits = edges | ((slope === null ? 0 : slope + 1) << 4) | (queue ? 128 : 0);
    (this.wire.upperPaths ??= []).push(this.index, z, bits);
  }

  push(
    surfaceZ: number,
    slope: number,
    waterHeight: number,
    flags: number,
    pathZ: number,
    pathEdges: number,
    pathSlopeDir: number | null,
    wallEdges: number,
  ): void {
    const w = this.wire;
    w.surfaceZ.push(surfaceZ);
    w.slope.push(slope);
    w.waterHeight.push(waterHeight);
    w.flags.push(flags);
    w.pathZ.push(pathZ);
    w.pathBits.push(
      (pathEdges & 15) | ((pathSlopeDir === null ? 0 : (pathSlopeDir & 3) + 1) << 4) | ((wallEdges & 15) << 8),
    );
    this.index++;
  }

  finish(): MapTilesWire {
    return this.wire;
  }
}

/** Encodes fully-formed tile summaries (tests, tools); the plugin uses `MapTilesEncoder` directly. */
export function encodeMapTiles(header: MapTilesHeader, tiles: TileSummary[]): MapTilesWire {
  const enc = new MapTilesEncoder(header);
  for (const t of tiles) {
    for (const f of t.features ?? []) enc.feature(f);
    for (const wall of t.walls ?? []) enc.wall(wall);
    for (const item of t.decorations ?? (t.decoration ? [t.decoration] : [])) enc.decoration(item);
    for (const index of t.smallSceneryIndices ?? []) enc.smallScenery(index);
    for (const s of t.spans ?? []) {
      enc.span(s.kind, s.baseZ, s.clearanceZ, s.mask, s.object);
    }
    for (const path of [t, ...(t.upperPaths ?? [])]) {
      if (path.pathIsQueue && path.queueRideId !== undefined) {
        enc.queue(path.pathZ, path.queueRideId, path.queueStation ?? 0);
      }
      if (path.pathAdditionIndex !== undefined || path.pathHasAddition) {
        enc.addition(path.pathZ, path.pathAdditionIndex, !!path.pathHasBin, !!path.pathAdditionBroken);
      }
    }
    for (const path of t.upperPaths ?? []) {
      enc.upperPath(path.pathZ, path.pathEdges, path.pathSlopeDir, path.pathIsQueue);
    }
    const flags =
      (t.owned ? TileFlag.OWNED : 0) |
      (t.landForSale ? TileFlag.LAND_FOR_SALE : 0) |
      (t.rightsForSale ? TileFlag.RIGHTS_FOR_SALE : 0) |
      (t.hasRights ? TileFlag.CONSTRUCTION_RIGHTS : 0) |
      (t.hasPath ? TileFlag.HAS_PATH : 0) |
      (t.pathIsQueue ? TileFlag.PATH_IS_QUEUE : 0) |
      (t.hasTrack ? TileFlag.HAS_TRACK : 0) |
      (t.hasScenery ? TileFlag.HAS_SCENERY : 0) |
      (t.hasEntrance ? TileFlag.HAS_ENTRANCE : 0) |
      (t.isParkEntrance ? TileFlag.PARK_ENTRANCE : 0) |
      (t.pathHasBin ? TileFlag.PATH_HAS_BIN : 0) |
      (t.pathHasAddition ? TileFlag.PATH_HAS_ADDITION : 0) |
      (t.pathAdditionBroken ? TileFlag.PATH_ADDITION_BROKEN : 0) |
      (t.hasSmallScenery ? TileFlag.HAS_SMALL_SCENERY : 0);
    enc.push(
      t.surfaceZ,
      t.slope,
      t.waterHeight,
      flags,
      t.pathZ,
      t.pathEdges,
      t.pathSlopeDir,
      t.wallEdges ?? 0,
    );
  }
  return enc.finish();
}

/** Expands the columnar payload back into one `TileSummary` per tile (row-major). */
export function decodeMapTiles(wire: MapTilesWire): TileSummary[] {
  const count = wire.width * wire.height;
  const tiles: TileSummary[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const flags = wire.flags[i] ?? 0;
    const bits = wire.pathBits[i] ?? 0;
    const slopeCode = (bits >> 4) & 7;
    const wallEdges = (bits >> 8) & 15;
    const tile: TileSummary = {
      x: wire.x0 + (i % wire.width),
      y: wire.y0 + Math.floor(i / wire.width),
      surfaceZ: wire.surfaceZ[i] ?? 0,
      slope: wire.slope[i] ?? 0,
      waterHeight: wire.waterHeight[i] ?? 0,
      owned: (flags & TileFlag.OWNED) !== 0,
      ...(flags & TileFlag.LAND_FOR_SALE ? { landForSale: true } : {}),
      ...(flags & TileFlag.RIGHTS_FOR_SALE ? { rightsForSale: true } : {}),
      hasRights: (flags & TileFlag.CONSTRUCTION_RIGHTS) !== 0,
      hasPath: (flags & TileFlag.HAS_PATH) !== 0,
      pathZ: wire.pathZ[i] ?? 0,
      pathIsQueue: (flags & TileFlag.PATH_IS_QUEUE) !== 0,
      pathSlopeDir: slopeCode === 0 ? null : slopeCode - 1,
      pathEdges: bits & 15,
      hasTrack: (flags & TileFlag.HAS_TRACK) !== 0,
      hasScenery: (flags & TileFlag.HAS_SCENERY) !== 0,
      hasEntrance: (flags & TileFlag.HAS_ENTRANCE) !== 0,
    };
    if (wallEdges !== 0) tile.wallEdges = wallEdges;
    if ((flags & TileFlag.PARK_ENTRANCE) !== 0) tile.isParkEntrance = true;
    if (flags & TileFlag.PATH_HAS_BIN) tile.pathHasBin = true;
    if ((flags & TileFlag.PATH_HAS_ADDITION) !== 0) tile.pathHasAddition = true;
    if ((flags & TileFlag.PATH_ADDITION_BROKEN) !== 0) tile.pathAdditionBroken = true;
    if ((flags & TileFlag.HAS_SMALL_SCENERY) !== 0) tile.hasSmallScenery = true;
    tiles[i] = tile;
  }
  for (const [i, f] of wire.features ?? []) if (tiles[i]) (tiles[i].features ??= []).push(f);
  for (const [i, wall] of wire.walls ?? []) if (tiles[i]) (tiles[i].walls ??= []).push(wall);
  for (const [i, item] of wire.decorations ?? []) {
    const t = tiles[i];
    if (!t) continue;
    (t.decorations ??= []).push(item);
    if (t.decorations.length === 1) t.decoration = item;
    else delete t.decoration;
  }
  const scenery = wire.smallScenery ?? [];
  for (let i = 0; i + 1 < scenery.length; i += 2) {
    const tile = tiles[scenery[i]];
    if (tile) (tile.smallSceneryIndices ??= []).push(scenery[i + 1]);
  }
  const spans = wire.spans;
  const details = wire.spanDetails ?? [];
  let j = 0;
  for (let i = 0; i + 3 < spans.length; i += 4) {
    const tile = tiles[spans[i]];
    const kind = SPAN_KINDS[spans[i + 1]];
    if (!tile || !kind) continue;
    const span: TileSpan = { kind, baseZ: spans[i + 2], clearanceZ: spans[i + 3] };
    if (details[j] === i / 4) {
      span.mask = details[j + 1];
      if (details[j + 2] >= 0) span.object = details[j + 2];
      j += 3;
    }
    (tile.spans ??= []).push(span);
  }
  const upper = wire.upperPaths ?? [];
  for (let i = 0; i + 2 < upper.length; i += 3) {
    const tile = tiles[upper[i]];
    if (!tile) continue;
    const bits = upper[i + 2];
    const slope = (bits >> 4) & 7;
    (tile.upperPaths ??= []).push({
      pathZ: upper[i + 1], pathIsQueue: (bits & 128) !== 0,
      pathEdges: bits & 15, pathSlopeDir: slope ? slope - 1 : null,
    });
  }
  function layerAt(index: number, z: number): PathLayer | undefined {
    const tile = tiles[index];
    return tile?.pathZ === z ? tile : tile?.upperPaths?.find((p) => p.pathZ === z);
  }
  const queues = wire.queues ?? [];
  for (let i = 0; i + 3 < queues.length; i += 4) {
    const path = layerAt(queues[i], queues[i + 1]);
    if (!path?.pathIsQueue) continue;
    path.queueRideId = queues[i + 2];
    path.queueStation = queues[i + 3];
  }
  const additions = wire.additions ?? [];
  for (let i = 0; i + 3 < additions.length; i += 4) {
    const path = layerAt(additions[i], additions[i + 1]);
    if (!path) continue;
    path.pathHasAddition = true;
    if (additions[i + 2] >= 0) path.pathAdditionIndex = additions[i + 2];
    const flags = additions[i + 3];
    if (flags & TileFlag.PATH_HAS_BIN) path.pathHasBin = true;
    if (flags & TileFlag.PATH_ADDITION_BROKEN) path.pathAdditionBroken = true;
  }
  return tiles;
}
