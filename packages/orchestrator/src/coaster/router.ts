import {
  TrackElemType,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import { advanceHead, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import {
  isTrackFootprintClear,
  maxTrackHeightZ,
  spansOverlap,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";

export type SlopeState = -1 | 0 | 1;

export interface ReturnRouteOptions {
  /** Maximum A* node expansions before giving up (default `6000`). */
  maxNodes?: number;
  /** Weighted A* inflation factor (default `1.25`). */
  heuristicWeight?: number;
  /** Allow chain-lift climbs back up to station height if track head is below it (default `true`). */
  allowChainClimb?: boolean;
  /** Number of trailing flat pieces before station to convert to trim brakes (default `2`). */
  brakeRunTiles?: number;
  /** Skip terrain/scenery clearance checks (only checks ownership + track spans). */
  ignoreTerrain?: boolean;
  /** Maximum height above ground surface in world Z units (defaults to `maxTrackHeightZ(spec)`). */
  maxHeightAboveGroundZ?: number;
  /** Maximum absolute world Z. */
  maxAbsZ?: number;
  /** Extra padding around start/goal bounding box in tiles (default `12`). */
  searchPaddingTiles?: number;
}

export interface ReturnRouteResult {
  found: boolean;
  pieces: CoasterSimPieceInput[];
  tiles: PieceTile[];
  nodesExpanded: number;
  hasBrakeRun: boolean;
  hasChainClimb: boolean;
}

interface RouteNode {
  head: TrackHead;
  tx: number;
  ty: number;
  slope: SlopeState;
  g: number;
  f: number;
  parent: RouteNode | null;
  piece: CoasterSimPieceInput | null;
  tiles: PieceTile[];
}

interface TransitionSpec {
  fromSlope: SlopeState;
  toSlope: SlopeState;
  type: number;
  cost: number;
  isClimb?: boolean;
}

const E = TrackElemType;

const TRANSITIONS: readonly TransitionSpec[] = [
  { fromSlope: 0, toSlope: 0, type: E.FLAT, cost: 1.0 },
  { fromSlope: 0, toSlope: 0, type: E.LEFT_QUARTER_TURN_3_TILES, cost: 3.2 },
  { fromSlope: 0, toSlope: 0, type: E.RIGHT_QUARTER_TURN_3_TILES, cost: 3.2 },
  { fromSlope: 0, toSlope: 0, type: E.LEFT_QUARTER_TURN_1_TILE, cost: 3.8 },
  { fromSlope: 0, toSlope: 0, type: E.RIGHT_QUARTER_TURN_1_TILE, cost: 3.8 },
  { fromSlope: 0, toSlope: 0, type: E.S_BEND_LEFT, cost: 4.2 },
  { fromSlope: 0, toSlope: 0, type: E.S_BEND_RIGHT, cost: 4.2 },
  { fromSlope: 0, toSlope: 0, type: E.LEFT_QUARTER_TURN_5_TILES, cost: 5.4 },
  { fromSlope: 0, toSlope: 0, type: E.RIGHT_QUARTER_TURN_5_TILES, cost: 5.4 },
  { fromSlope: 0, toSlope: 1, type: E.FLAT_TO_UP_25, cost: 2.0, isClimb: true },
  { fromSlope: 1, toSlope: 1, type: E.UP_25, cost: 1.8, isClimb: true },
  { fromSlope: 1, toSlope: 0, type: E.UP_25_TO_FLAT, cost: 1.6, isClimb: true },
  { fromSlope: 0, toSlope: -1, type: E.FLAT_TO_DOWN_25, cost: 1.4 },
  { fromSlope: -1, toSlope: -1, type: E.DOWN_25, cost: 1.2 },
  { fromSlope: -1, toSlope: 0, type: E.DOWN_25_TO_FLAT, cost: 1.2 },
];

class MinHeap<T extends { f: number }> {
  private readonly data: T[] = [];

  get size(): number {
    return this.data.length;
  }

  push(item: T): void {
    this.data.push(item);
    this.siftUp(this.data.length - 1);
  }

  pop(): T | undefined {
    const top = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0 && last !== undefined) {
      this.data[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.data[parent]!.f <= this.data[i]!.f) break;
      const tmp = this.data[parent]!;
      this.data[parent] = this.data[i]!;
      this.data[i] = tmp;
      i = parent;
    }
  }

  private siftDown(idx: number): void {
    let i = idx;
    const n = this.data.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.data[left]!.f < this.data[smallest]!.f) smallest = left;
      if (right < n && this.data[right]!.f < this.data[smallest]!.f) smallest = right;
      if (smallest === i) break;
      const tmp = this.data[i]!;
      this.data[i] = this.data[smallest]!;
      this.data[smallest] = tmp;
      i = smallest;
    }
  }
}

function stateKey(tx: number, ty: number, z: number, dir: number, slope: SlopeState): string {
  return `${tx},${ty},${z},${dir},${slope}`;
}

function estimateHeuristic(
  tx: number,
  ty: number,
  z: number,
  dir: number,
  slope: SlopeState,
  goalTx: number,
  goalTy: number,
  goalZ: number,
  goalDir: number,
): number {
  const dx = Math.abs(tx - goalTx);
  const dy = Math.abs(ty - goalTy);
  const dzSteps = Math.abs(z - goalZ) / 8;
  const turnDelta = (dir - goalDir) & 3;
  const turnCost = turnDelta === 0 ? 0 : turnDelta === 2 ? 5.0 : 2.5;
  const slopeCost = slope !== 0 ? 1.0 : 0;
  return dx + dy + dzSteps * 1.1 + turnCost + slopeCost;
}

function overlapsParentPath(node: RouteNode, newTiles: readonly PieceTile[]): boolean {
  for (let cur: RouteNode | null = node; cur !== null; cur = cur.parent) {
    for (const prevTile of cur.tiles) {
      for (const nextTile of newTiles) {
        if (prevTile.x === nextTile.x && prevTile.y === nextTile.y && spansOverlap(prevTile, nextTile)) {
          return true;
        }
      }
    }
  }
  return false;
}

function applyBrakeRun(
  pieces: CoasterSimPieceInput[],
  brakeRunTiles: number,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
): boolean {
  if (brakeRunTiles <= 0 || !spec.flags.brakes || !segmentsByType.has(E.BRAKES)) {
    return false;
  }
  const supported = new Set(spec.supportedTrackTypes);
  if (!supported.has(E.BRAKES)) return false;

  // Graduated brake speeds (4 ~ 9 mph, 6 ~ 13.5 mph, 8 ~ 18 mph, 10 ~ 22.5 mph)
  const targetIndices: number[] = [];
  for (let i = pieces.length - 1; i >= 0 && targetIndices.length < brakeRunTiles; i--) {
    const piece = pieces[i]!;
    if (piece.type !== E.FLAT || piece.hasChain) break;
    targetIndices.push(i);
  }
  if (targetIndices.length === 0) return false;

  for (let k = 0; k < targetIndices.length; k++) {
    const idx = targetIndices[k]!;
    // Closest to station (k=0) is slowest (4 = ~9 mph); earlier brakes step up gently.
    const brakeSpeed = Math.min(30, 4 + k * 2);
    pieces[idx] = {
      ...pieces[idx]!,
      type: E.BRAKES,
      brakeSpeed,
    };
  }
  return true;
}

/**
 * 3D track-piece A* solver that finds a legal, collision-free path from `start`
 * (the open track head) back to `goal` (the entry of the station).
 */
export function findReturnToStationPath(
  grid: TileGrid,
  start: TrackHead,
  goal: TrackHead,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  occupiedSpans: OccupiedTrackSpans,
  opts: ReturnRouteOptions = {},
): ReturnRouteResult {
  const emptyResult = (nodesExpanded = 0): ReturnRouteResult => ({
    found: false,
    pieces: [],
    tiles: [],
    nodesExpanded,
    hasBrakeRun: false,
    hasChainClimb: false,
  });

  if ((start.direction & 4) !== 0 || (goal.direction & 4) !== 0) {
    return emptyResult();
  }

  const startTx = worldToTile(start.x);
  const startTy = worldToTile(start.y);
  const goalTx = worldToTile(goal.x);
  const goalTy = worldToTile(goal.y);
  const goalDir = goal.direction & 3;
  const startDir = start.direction & 3;

  if (startTx === goalTx && startTy === goalTy && start.z === goal.z && startDir === goalDir) {
    return {
      found: true,
      pieces: [],
      tiles: [],
      nodesExpanded: 0,
      hasBrakeRun: false,
      hasChainClimb: false,
    };
  }

  const maxNodes = opts.maxNodes ?? 6000;
  const heuristicWeight = opts.heuristicWeight ?? 1.25;
  const allowChainClimb = opts.allowChainClimb ?? true;
  const brakeRunTiles = opts.brakeRunTiles ?? 2;
  const pad = opts.searchPaddingTiles ?? 12;

  const supportedSet = new Set(spec.supportedTrackTypes);
  const activeTransitions: Record<SlopeState, TransitionSpec[]> = {
    [-1]: [],
    [0]: [],
    [1]: [],
  };

  for (const tr of TRANSITIONS) {
    if (tr.isClimb && !allowChainClimb) continue;
    if (!supportedSet.has(tr.type) || !segmentsByType.has(tr.type)) continue;
    activeTransitions[tr.fromSlope].push(tr);
  }

  const clearanceOpts: TrackClearanceOptions = {
    ignoreTerrain: opts.ignoreTerrain,
    maxAbsZ: opts.maxAbsZ,
    maxHeightAboveGroundZ: opts.maxHeightAboveGroundZ ?? maxTrackHeightZ(spec),
  };

  const minBoundX = Math.max(0, Math.min(startTx, goalTx) - pad);
  const maxBoundX = Math.min(grid.width - 1, Math.max(startTx, goalTx) + pad);
  const minBoundY = Math.max(0, Math.min(startTy, goalTy) - pad);
  const maxBoundY = Math.min(grid.height - 1, Math.max(startTy, goalTy) + pad);

  const open = new MinHeap<RouteNode>();
  const bestG = new Map<string, number>();

  const h0 = estimateHeuristic(startTx, startTy, start.z, startDir, 0, goalTx, goalTy, goal.z, goalDir);
  const root: RouteNode = {
    head: { x: start.x, y: start.y, z: start.z, direction: startDir },
    tx: startTx,
    ty: startTy,
    slope: 0,
    g: 0,
    f: heuristicWeight * h0,
    parent: null,
    piece: null,
    tiles: [],
  };
  open.push(root);
  bestG.set(stateKey(startTx, startTy, start.z, startDir, 0), 0);

  let nodesExpanded = 0;

  while (open.size > 0 && nodesExpanded < maxNodes) {
    const cur = open.pop()!;
    const curKey = stateKey(cur.tx, cur.ty, cur.head.z, cur.head.direction & 3, cur.slope);
    if (cur.g > (bestG.get(curKey) ?? Infinity)) {
      continue;
    }

    if (
      cur.tx === goalTx &&
      cur.ty === goalTy &&
      cur.head.z === goal.z &&
      (cur.head.direction & 3) === goalDir &&
      cur.slope === 0
    ) {
      const pieces: CoasterSimPieceInput[] = [];
      const tiles: PieceTile[] = [];
      let hasChainClimb = false;

      const chainNodes: RouteNode[] = [];
      for (let n: RouteNode | null = cur; n !== null && n.piece !== null; n = n.parent) {
        chainNodes.push(n);
      }
      chainNodes.reverse();

      for (const n of chainNodes) {
        const piece = n.piece!;
        if (piece.hasChain) hasChainClimb = true;
        pieces.push(piece);
        tiles.push(...n.tiles);
      }

      const hasBrakeRun = applyBrakeRun(pieces, brakeRunTiles, spec, segmentsByType);
      return {
        found: true,
        pieces,
        tiles,
        nodesExpanded,
        hasBrakeRun,
        hasChainClimb,
      };
    }

    nodesExpanded++;

    for (const tr of activeTransitions[cur.slope]) {
      const seg = segmentsByType.get(tr.type);
      if (!seg) continue;

      const stepped = advanceHead(cur.head, seg);
      if ((stepped.next.direction & 4) !== 0) continue;

      const nextTx = worldToTile(stepped.next.x);
      const nextTy = worldToTile(stepped.next.y);
      if (nextTx < minBoundX || nextTx > maxBoundX || nextTy < minBoundY || nextTy > maxBoundY) {
        continue;
      }

      const nextDir = stepped.next.direction & 3;
      const nextKey = stateKey(nextTx, nextTy, stepped.next.z, nextDir, tr.toSlope);
      const nextG = cur.g + tr.cost;
      if (nextG >= (bestG.get(nextKey) ?? Infinity)) {
        continue;
      }

      if (!isTrackFootprintClear(grid, stepped.piece.tiles, occupiedSpans, clearanceOpts)) {
        continue;
      }
      if (overlapsParentPath(cur, stepped.piece.tiles)) {
        continue;
      }

      bestG.set(nextKey, nextG);
      const h = estimateHeuristic(nextTx, nextTy, stepped.next.z, nextDir, tr.toSlope, goalTx, goalTy, goal.z, goalDir);
      const useChain = Boolean(tr.isClimb && allowChainClimb && spec.flags.chainLift);

      open.push({
        head: { x: stepped.next.x, y: stepped.next.y, z: stepped.next.z, direction: nextDir },
        tx: nextTx,
        ty: nextTy,
        slope: tr.toSlope,
        g: nextG,
        f: nextG + heuristicWeight * h,
        parent: cur,
        piece: {
          type: tr.type,
          x: stepped.piece.x,
          y: stepped.piece.y,
          z: stepped.piece.z,
          direction: stepped.piece.direction,
          ...(useChain ? { hasChain: true } : {}),
        },
        tiles: stepped.piece.tiles,
      });
    }
  }

  return emptyResult(nodesExpanded);
}

/** Convenience wrapper answering whether at least one legal return-to-station route exists. */
export function canCloseCircuit(
  grid: TileGrid,
  start: TrackHead,
  goal: TrackHead,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  occupiedSpans: OccupiedTrackSpans,
  opts: ReturnRouteOptions = {},
): boolean {
  return findReturnToStationPath(grid, start, goal, spec, segmentsByType, occupiedSpans, opts).found;
}
