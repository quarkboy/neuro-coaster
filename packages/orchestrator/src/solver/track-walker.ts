import {
  CLEARANCE_Z,
  TrackElemType,
  dirDelta,
  rotateXY,
  tileToWorld,
  worldToTile,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";

/**
 * Track-head geometry: where a piece goes given where the previous one ended.
 * This is the one place that knows how OpenRCT2 chains track pieces; `.td6`
 * placement and the coaster builder (add / undo element, return-to-station
 * search) both build on it.
 */

/** Position and heading at the open end of a track, in world units. */
export interface TrackHead {
  x: number;
  y: number;
  z: number;
  /** 0-3 cardinal; bit 2 set while travelling diagonally. */
  direction: number;
}

/** One tile a piece occupies, with the Z range it blocks. */
export interface PieceTile {
  /** Sequence boundaries survive flattening several elements into one macro. */
  continuation?: boolean;
  onlyAboveGround?: boolean;
  onlyUnderwater?: boolean;
  /** Tile coordinates. */
  x: number;
  y: number;
  lowZ: number;
  highZ: number;
}

/** A piece resolved to the arguments `trackplace` needs plus its footprint. */
export interface WalkedPiece {
  /** World coordinates of the piece origin. */
  x: number;
  y: number;
  z: number;
  /** Cardinal placement direction (0-3). */
  direction: number;
  tiles: PieceTile[];
}

/** Places `seg` at `head`; returns the resolved piece and the head after it. */
export function advanceHead(
  head: TrackHead,
  seg: TrackSegmentInfo,
): { piece: WalkedPiece; next: TrackHead } {
  const placeDir = head.direction & 3;
  const placeZ = head.z - seg.beginZ;

  // OpenRCT2 TrackData.cpp adds the full rise of a straight grade to
  // the vehicle clearance, including the 8-unit transition to/from flat.
  const rise = seg.type >= TrackElemType.UP_25 && seg.type <= TrackElemType.DOWN_25_TO_FLAT
    ? Math.abs(seg.endZ - seg.beginZ) : 0;
  const tiles: PieceTile[] = seg.elements.map((el, sequence) => {
    const off = rotateXY(el.x, el.y, placeDir);
    const lowZ = placeZ + el.z;
    return {
      ...(sequence ? { continuation: true } : {}),
      ...(seg.onlyAboveGround ? { onlyAboveGround: true } : {}),
      ...(seg.onlyUnderwater ? { onlyUnderwater: true } : {}),
      x: worldToTile(head.x + off.x),
      y: worldToTile(head.y + off.y),
      lowZ,
      highZ: lowZ + rise + CLEARANCE_Z,
    };
  });

  const end = rotateXY(seg.endX, seg.endY, placeDir);
  let x = head.x + end.x;
  let y = head.y + end.y;
  let direction = (head.direction + seg.endDirection - seg.beginDirection) & 3;
  if (seg.endDirection & 4) {
    // Diagonal exits stay on the end tile; the next diagonal piece starts there.
    direction |= 4;
  } else {
    const step = dirDelta(direction);
    x += tileToWorld(step.dx);
    y += tileToWorld(step.dy);
  }

  return {
    piece: { x: head.x, y: head.y, z: placeZ, direction: placeDir, tiles },
    next: { x, y, z: placeZ + seg.endZ, direction },
  };
}

/**
 * Walks a sequence of piece types from `start`. Returns null if any piece
 * type has no known geometry.
 */
export function walkTrack(
  pieceTypes: Iterable<number>,
  segmentsByType: Map<number, TrackSegmentInfo>,
  start: TrackHead,
): { pieces: WalkedPiece[]; end: TrackHead } | null {
  const pieces: WalkedPiece[] = [];
  let head = start;
  for (const type of pieceTypes) {
    const seg = segmentsByType.get(type);
    if (!seg) return null;
    const step = advanceHead(head, seg);
    pieces.push(step.piece);
    head = step.next;
  }
  return { pieces, end: head };
}

/** Moves a walked piece by a tile offset and a Z offset. */
export function translatePiece(piece: WalkedPiece, dxTiles: number, dyTiles: number, dz: number): WalkedPiece {
  return {
    x: piece.x + tileToWorld(dxTiles),
    y: piece.y + tileToWorld(dyTiles),
    z: piece.z + dz,
    direction: piece.direction,
    tiles: piece.tiles.map((t) => ({
      ...t,
      x: t.x + dxTiles,
      y: t.y + dyTiles,
      lowZ: t.lowZ + dz,
      highZ: t.highZ + dz,
    })),
  };
}
