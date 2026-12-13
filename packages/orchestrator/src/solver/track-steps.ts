import {
  DIR_DELTAS,
  rotateXY,
  type TrackSegmentInfo,
  TrackPlaceFlag,
  dirDelta,
  reverseDir,
  tileToWorld,
  worldToTile,
  type CoasterSimPieceInput,
  type EngineActionCall,
} from "@neuro-coaster/protocol";
import type { BuildStep } from "./build-plan.ts";
import {
  pathTileToActionCall,
  type FootpathStyleConfig,
  type PathEndpoint,
  type PlannedPathTile,
} from "./pathfinder.ts";

/**
 * The one place track pieces, station huts and planned paths are turned into
 * game actions and build steps. Transport routes and the custom coaster
 * builder both go through here.
 *
 * Pass `rideId` when the ride already exists (a live draft). Leave it out for
 * a `BuildPlan`, whose executor fills in the ride it creates.
 */

/** A hut beside a station: tile position, station height, and the direction facing into the station. */
export interface HutPlacement {
  x: number;
  y: number;
  z: number;
  direction: number;
}

export function trackPlaceCall(piece: CoasterSimPieceInput, rideType: number, rideId?: number): EngineActionCall {
  return {
    action: "trackplace",
    args: {
      x: piece.x,
      y: piece.y,
      z: piece.z,
      direction: piece.direction,
      ...(rideId !== undefined ? { ride: rideId } : {}),
      trackType: piece.type,
      rideType,
      brakeSpeed: piece.brakeSpeed ?? 0,
      colour: 0,
      seatRotation: piece.seatRotation ?? 0,
      trackPlaceFlags:
        (piece.hasChain ? TrackPlaceFlag.CHAIN_LIFT : 0) | (piece.inverted ? TrackPlaceFlag.INVERTED : 0),
      isFromTrackDesign: false,
    },
  };
}

// trackplace takes the drawing origin, but trackremove looks up an actual
// sequence on the map. In particular, a descending helix starts above its origin.
export function removalOrigin(piece: CoasterSimPieceInput, segment: TrackSegmentInfo): CoasterSimPieceInput {
  const first = segment.elements[0];
  if (!first) return piece;
  const offset = rotateXY(first.x, first.y, piece.direction);
  return { ...piece, x: piece.x + offset.x, y: piece.y + offset.y, z: piece.z + first.z };
}

export function trackRemoveCall(piece: CoasterSimPieceInput): EngineActionCall {
  return {
    action: "trackremove",
    args: {
      x: piece.x,
      y: piece.y,
      z: piece.z,
      direction: piece.direction,
      trackType: piece.type,
      sequence: 0,
    },
  };
}

export function trackPlaceStep(piece: CoasterSimPieceInput, rideType: number, rideId?: number): BuildStep {
  return {
    kind: "track",
    tile: { x: worldToTile(piece.x), y: worldToTile(piece.y) },
    z: piece.z,
    call: trackPlaceCall(piece, rideType, rideId),
    usesRide: true,
  };
}

export function trackRemoveStep(piece: CoasterSimPieceInput): BuildStep {
  return {
    kind: "demolish",
    tile: { x: worldToTile(piece.x), y: worldToTile(piece.y) },
    z: piece.z,
    call: trackRemoveCall(piece),
    usesRide: false,
  };
}

/** The tile just outside a hut, where its path starts, as a pathfinder endpoint. */
export function hutDoorstep(hut: HutPlacement): PathEndpoint {
  const outDir = reverseDir(hut.direction);
  const d = dirDelta(outDir);
  return { x: hut.x + d.dx, y: hut.y + d.dy, z: hut.z, fromDir: outDir };
}

/** An entrance or exit hut for station number `station`. */
export function hutStep(hut: HutPlacement, station: number, isExit: boolean, rideId?: number): BuildStep {
  return {
    kind: isExit ? "exit" : "entrance",
    tile: { x: hut.x, y: hut.y },
    z: hut.z,
    call: {
      action: "rideentranceexitplace",
      args: {
        x: tileToWorld(hut.x),
        y: tileToWorld(hut.y),
        direction: hut.direction,
        station,
        isExit,
        ...(rideId !== undefined ? { ride: rideId } : {}),
      },
    },
    usesRide: true,
  };
}

/**
 * Footpath steps for a planned path. Paths are planned from the hut out to
 * the park's paths and built the other way round: each piece then continues
 * from one that exists, which is the only way the game's path tools can build
 * off the ground.
 */
export function pathSteps(path: readonly PlannedPathTile[], style: FootpathStyleConfig): BuildStep[] {
  return [...path].reverse().map((p, i, ordered) => {
    const previous = ordered[i - 1];
    const call = pathTileToActionCall(p, style);
    // Continue from the last piece even beside another path. The first
    // piece starts on the existing network and keeps automatic direction.
    if (p.isQueue && previous) {
      const delta = DIR_DELTAS.find(d => previous.x + d.dx === p.x && previous.y + d.dy === p.y);
      if (delta) call.args.direction = delta.dir;
    }
    return {
      kind: p.isQueue ? "queue" : "path",
      tile: { x: p.x, y: p.y },
      z: p.baseZ,
      call,
      usesRide: false,
    };
  });
}
