import {
  CLEARANCE_Z,
  HEAT_CELL_TILES,
  TrackElemType,
  manhattan,
  rotateXY,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type GuestHeatCell,
  type RideTrackPieceInfo,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { PieceTile, TrackHead } from "../solver/track-walker.ts";
import { hasWater, type TileGrid } from "../world/tile-grid.ts";
import {
  isTrackFootprintClear,
  walkMacroSpecs,
  withOccupiedSpans,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";
import { canCloseCircuit } from "./router.ts";

type AttractorKind =
  | "interlocking_loop"
  | "loop_eye"
  | "midway_headchopper"
  | "water_skim"
  | "track_near_miss";

export interface SpatialAttractor {
  kind: AttractorKind;
  x: number;
  y: number;
  minZ: number;
  maxZ: number;
  label: string;
  weight: number;
}

interface AttractorHit {
  kind: AttractorKind;
  badge: string;
  score: number;
}

interface AttractorApproach {
  kind: AttractorKind;
  badge: string;
  label: string;
  score: number;
  pieces: CoasterSimPieceInput[];
  tiles: PieceTile[];
  next: TrackHead;
}

const E = TrackElemType;

/** What each feature is called, and roughly what it adds to the excitement rating. */
const FEATURES: Record<AttractorKind, { name: string; excitement: number }> = {
  interlocking_loop: { name: "Build interlocking vertical loop", excitement: 0.8 },
  loop_eye: { name: "Thread vertical loop", excitement: 0.6 },
  water_skim: { name: "Water skim", excitement: 0.3 },
  midway_headchopper: { name: "Midway headchopper", excitement: 0.3 },
  track_near_miss: { name: "Track near-miss", excitement: 0.3 },
};

function starLabel(kind: AttractorKind): string {
  const { name, excitement } = FEATURES[kind];
  return `★ ${name} (+${excitement.toFixed(1)} est. Excitement)`;
}

/** Tiles a placed piece occupies. Without the piece's geometry, only the tile it starts on. */
function placedPieceTiles(p: RideTrackPieceInfo, segmentsByType: ReadonlyMap<number, TrackSegmentInfo>): PieceTile[] {
  const seg = segmentsByType.get(p.type);
  const first = seg?.elements[0];
  if (!seg || !first) {
    return [{ x: worldToTile(p.x), y: worldToTile(p.y), lowZ: p.z, highZ: p.z + CLEARANCE_Z }];
  }
  // A placed piece reports the height of its first element.
  return seg.elements.map((el) => {
    const off = rotateXY(el.x, el.y, p.direction & 3);
    const lowZ = p.z - first.z + el.z;
    return { x: worldToTile(p.x + off.x), y: worldToTile(p.y + off.y), lowZ, highZ: lowZ + CLEARANCE_Z };
  });
}

/**
 * The hollow of a vertical loop: every tile the loop crosses twice, once on
 * the way in or out and once over the top, with the gap between the two.
 */
function loopEyes(tiles: readonly PieceTile[]): PieceTile[] {
  const byTile = new Map<string, PieceTile[]>();
  for (const t of tiles) {
    const key = `${t.x},${t.y}`;
    byTile.set(key, [...(byTile.get(key) ?? []), t]);
  }
  const eyes: PieceTile[] = [];
  for (const stack of byTile.values()) {
    if (stack.length < 2) continue;
    const bottom = stack.reduce((a, b) => (a.lowZ <= b.lowZ ? a : b));
    const top = stack.reduce((a, b) => (a.lowZ >= b.lowZ ? a : b));
    // A track fits through only if the gap is a full clearance tall.
    if (top.lowZ - bottom.highZ >= CLEARANCE_Z) {
      eyes.push({ x: bottom.x, y: bottom.y, lowZ: bottom.highZ, highZ: top.lowZ });
    }
  }
  return eyes;
}

/**
 * Scans the live park grid, guest heat map, and placed rides for high-excitement
 * spatial features: vertical loop eyes, busy midway headchoppers, water skims,
 * and neighboring track near-misses. Track features come from each piece's
 * real footprint, taken from `segmentsByType`.
 */
export function scanSpatialAttractors(
  grid: TileGrid,
  existingTracks: readonly RideTrackPieceInfo[],
  heatCells: readonly GuestHeatCell[],
  segmentsByType: ReadonlyMap<number, TrackSegmentInfo>,
  excludeRideId?: number,
): SpatialAttractor[] {
  const attractors: SpatialAttractor[] = [];
  const heatLookup = new Map<string, number>();
  for (const hc of heatCells) {
    heatLookup.set(`${hc.cellX},${hc.cellY}`, hc.count);
  }

  // 1. Track-derived attractors: loop eyes + track near-misses
  for (const p of existingTracks) {
    const tiles = placedPieceTiles(p, segmentsByType);

    if (p.type === E.LEFT_VERTICAL_LOOP || p.type === E.RIGHT_VERTICAL_LOOP) {
      for (const eye of loopEyes(tiles)) {
        attractors.push({
          kind: "loop_eye",
          x: eye.x,
          y: eye.y,
          minZ: eye.lowZ,
          maxZ: eye.highZ,
          label: starLabel("loop_eye"),
          weight: 50,
        });
      }
    }

    if (excludeRideId !== undefined && p.rideId === excludeRideId) {
      continue;
    }

    // Track near-miss zones alongside non-station coaster/track elements
    if (p.station === null) {
      for (const tile of tiles) {
        attractors.push({
          kind: "track_near_miss",
          x: tile.x,
          y: tile.y,
          minZ: Math.max(16, tile.lowZ - 24),
          maxZ: tile.lowZ + 48,
          label: starLabel("track_near_miss"),
          weight: 20,
        });
      }
    }
  }

  // 2. Midway headchoppers & water skims from TileGrid
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (!t || !t.owned) continue;

      if (t.hasPath && !t.pathIsQueue && !t.hasEntrance) {
        const heat = heatLookup.get(`${Math.floor(x / HEAT_CELL_TILES)},${Math.floor(y / HEAT_CELL_TILES)}`) ?? 0;
        attractors.push({
          kind: "midway_headchopper",
          x,
          y,
          minZ: t.pathZ + 32,
          maxZ: t.pathZ + 64,
          label: starLabel("midway_headchopper"),
          weight: 22 + Math.min(12, Math.floor(heat / 5)),
        });
      } else if (hasWater(t) && !t.hasTrack && !t.hasPath) {
        attractors.push({
          kind: "water_skim",
          x,
          y,
          minZ: t.waterHeight + 8,
          maxZ: t.waterHeight + 32,
          label: starLabel("water_skim"),
          weight: 26,
        });
      }
    }
  }

  return attractors;
}

/**
 * Evaluates whether a candidate macro element's tiles hit any spatial attractor
 * (loop interlocking, midway headchopper, water skim, or neighbor near-miss).
 */
export function evaluateMacroAttractors(
  walkedTiles: readonly PieceTile[],
  attractors: readonly SpatialAttractor[],
): AttractorHit | null {
  let best: AttractorHit | null = null;

  for (const tile of walkedTiles) {
    for (const a of attractors) {
      const dx = Math.abs(tile.x - a.x);
      const dy = Math.abs(tile.y - a.y);
      // A near-miss is a pass alongside; everything else has to be on the tile itself.
      const maxTileOffset = a.kind === "track_near_miss" ? 1 : 0;
      if (dx > maxTileOffset || dy > maxTileOffset) continue;
      if (tile.highZ <= a.minZ || tile.lowZ >= a.maxZ) continue;

      const bonus = dx === 0 && dy === 0 ? 5 : 0;
      const score = a.weight + bonus;
      if (!best || score > best.score) {
        best = {
          kind: a.kind,
          badge: a.label,
          score,
        };
      }
    }
  }

  return best;
}

/** Approaches offered, and the search that finds them. */
const MAX_APPROACHES = 2;
const MAX_APPROACH_PIECES = 6;
const MAX_EXPANSIONS = 260;
/** Search budget for "can this approach still get home". */
const ROUTE_MAX_NODES = 1500;

interface ApproachPrimitive {
  types: readonly number[];
  requiresLoop?: boolean;
}

function buildApproachPrimitives(spec: CoasterRideSpec, segmentsByType: ReadonlyMap<number, TrackSegmentInfo>): ApproachPrimitive[] {
  const sup = new Set(spec.supportedTrackTypes);
  const has = (...types: number[]) => types.every((t) => sup.has(t) && segmentsByType.has(t));
  const prims: ApproachPrimitive[] = [];
  if (has(E.FLAT)) prims.push({ types: [E.FLAT] });
  if (has(E.FLAT_TO_LEFT_BANK)) {
    if (has(E.FLAT_TO_LEFT_BANK, E.LEFT_BANKED_QUARTER_TURN_3_TILES, E.LEFT_BANK_TO_FLAT)) {
      prims.push({ types: [E.FLAT_TO_LEFT_BANK, E.LEFT_BANKED_QUARTER_TURN_3_TILES, E.LEFT_BANK_TO_FLAT] });
    }
    if (has(E.FLAT_TO_RIGHT_BANK, E.RIGHT_BANKED_QUARTER_TURN_3_TILES, E.RIGHT_BANK_TO_FLAT)) {
      prims.push({ types: [E.FLAT_TO_RIGHT_BANK, E.RIGHT_BANKED_QUARTER_TURN_3_TILES, E.RIGHT_BANK_TO_FLAT] });
    }
  } else {
    if (has(E.LEFT_QUARTER_TURN_3_TILES)) prims.push({ types: [E.LEFT_QUARTER_TURN_3_TILES] });
    if (has(E.RIGHT_QUARTER_TURN_3_TILES)) prims.push({ types: [E.RIGHT_QUARTER_TURN_3_TILES] });
  }
  if (has(E.S_BEND_LEFT)) prims.push({ types: [E.S_BEND_LEFT] });
  if (has(E.S_BEND_RIGHT)) prims.push({ types: [E.S_BEND_RIGHT] });
  if (has(E.FLAT_TO_UP_25, E.UP_25_TO_FLAT)) prims.push({ types: [E.FLAT_TO_UP_25, E.UP_25_TO_FLAT] });
  if (has(E.FLAT_TO_DOWN_25, E.DOWN_25_TO_FLAT)) prims.push({ types: [E.FLAT_TO_DOWN_25, E.DOWN_25_TO_FLAT] });
  for (const loop of [E.LEFT_VERTICAL_LOOP, E.RIGHT_VERTICAL_LOOP]) {
    const types = [E.FLAT_TO_UP_25, loop, E.DOWN_25_TO_FLAT];
    if (has(...types)) prims.push({ types, requiresLoop: true });
  }
  return prims;
}

/**
 * Searches a short (2-6 piece) verified, collision-free approach from `head` into
 * nearby spatial attractors (loop threading, interlocking loops, midway headchoppers,
 * water skims, or track near-misses), confirming `canCloseCircuit` afterward.
 */
export function planAttractorApproaches(
  grid: TileGrid,
  head: TrackHead,
  origin: TrackHead,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  occupiedSpans: OccupiedTrackSpans,
  attractors: readonly SpatialAttractor[],
  clearanceOpts: TrackClearanceOptions = {},
): AttractorApproach[] {
  const headTx = worldToTile(head.x);
  const headTy = worldToTile(head.y);

  const nearby = attractors
    .filter((a) => {
      const d = manhattan({ x: headTx, y: headTy }, { x: a.x, y: a.y });
      const midZ = (a.minZ + a.maxZ) / 2;
      return d >= 1 && d <= 9 && Math.abs(midZ - head.z) <= 48;
    })
    .sort((a, b) => {
      const scoreA = a.weight - manhattan({ x: headTx, y: headTy }, a) * 2;
      const scoreB = b.weight - manhattan({ x: headTx, y: headTy }, b) * 2;
      return scoreB - scoreA;
    })
    .slice(0, 12);

  if (nearby.length === 0) return [];
  const hasLoopTarget = nearby.some((a) => a.kind === "loop_eye");
  const primitives = buildApproachPrimitives(spec, segmentsByType);
  if (primitives.length === 0) return [];

  interface QueueNode {
    head: TrackHead;
    pieces: CoasterSimPieceInput[];
    tiles: PieceTile[];
    spans: OccupiedTrackSpans;
    dist: number;
  }

  const bestDist = (tx: number, ty: number, z: number): number => {
    let min = Infinity;
    for (const a of nearby) {
      const d = Math.abs(tx - a.x) + Math.abs(ty - a.y) + Math.abs((a.minZ + a.maxZ) / 2 - z) / 16;
      if (d < min) min = d;
    }
    return min;
  };

  const queue: QueueNode[] = [
    {
      head,
      pieces: [],
      tiles: [],
      spans: occupiedSpans,
      dist: bestDist(headTx, headTy, head.z),
    },
  ];
  const visited = new Set<string>();
  const byKind = new Map<AttractorKind, AttractorApproach>();
  let expansions = 0;

  search: while (queue.length > 0 && expansions < MAX_EXPANSIONS) {
    queue.sort((a, b) => a.dist - b.dist || a.pieces.length - b.pieces.length);
    const cur = queue.shift()!;
    expansions++;

    const key = `${cur.head.x},${cur.head.y},${cur.head.z},${cur.head.direction & 3}`;
    if (visited.has(key)) continue;
    visited.add(key);

    for (const prim of primitives) {
      if (prim.requiresLoop && !hasLoopTarget && cur.pieces.length === 0) continue;
      if (cur.pieces.length + prim.types.length > MAX_APPROACH_PIECES) continue;

      const walked = walkMacroSpecs(cur.head, prim.types.map(type => ({ type })), segmentsByType);
      if (!walked) continue;
      if (!isTrackFootprintClear(grid, walked.tiles, cur.spans, clearanceOpts)) continue;

      const nextPieces = [...cur.pieces, ...walked.pieces];
      const nextTiles = [...cur.tiles, ...walked.tiles];
      const nextSpans = withOccupiedSpans(cur.spans, walked.tiles);

      let hit = nextPieces.length >= 2 ? evaluateMacroAttractors(nextTiles, nearby) : null;
      if (hit && prim.requiresLoop && hit.kind === "loop_eye") {
        hit = {
          kind: "interlocking_loop",
          badge: starLabel("interlocking_loop"),
          score: 65,
        };
      }

      if (hit && nextPieces.length >= 2) {
        const existing = byKind.get(hit.kind);
        if (!existing || hit.score > existing.score) {
          const closes = canCloseCircuit(grid, walked.end, origin, spec, segmentsByType, nextSpans, {
            maxNodes: ROUTE_MAX_NODES,
            maxHeightAboveGroundZ: clearanceOpts.maxHeightAboveGroundZ,
          });
          if (closes) {
            byKind.set(hit.kind, {
              kind: hit.kind,
              badge: hit.badge,
              label: `${hit.badge} (${nextPieces.length}-piece approach)`,
              score: hit.score,
              pieces: nextPieces,
              tiles: nextTiles,
              next: walked.end,
            });
            if (byKind.size >= MAX_APPROACHES) break search;
          }
        }
        continue;
      }

      if (nextPieces.length < MAX_APPROACH_PIECES) {
        const nx = worldToTile(walked.end.x);
        const ny = worldToTile(walked.end.y);
        const nd = bestDist(nx, ny, walked.end.z);
        if (nd <= cur.dist + 2) {
          queue.push({ head: walked.end, pieces: nextPieces, tiles: nextTiles, spans: nextSpans, dist: nd });
        }
      }
    }
  }

  return [...byKind.values()].sort((a, b) => b.score - a.score);
}
