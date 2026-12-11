import {
  TrackElemType,
  type CoasterRideSpec,
  type TileSummary,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { TileGrid } from "../../packages/orchestrator/src/world/tile-grid.ts";

const E = TrackElemType;

function flatGrid(width: number, height: number, defaultZ: number, unownedBorder: number): TileGrid {
  const tiles: TileSummary[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      tiles.push({
        x,
        y,
        surfaceZ: defaultZ,
        slope: 0,
        waterHeight: 0,
        owned:
          x >= unownedBorder && x < width - unownedBorder && y >= unownedBorder && y < height - unownedBorder,
        hasRights: false,
        hasPath: false,
        pathZ: 0,
        pathIsQueue: false,
        pathSlopeDir: null,
        pathEdges: 0,
        hasTrack: false,
        hasScenery: false,
        hasEntrance: false,
        spans: [],
      });
    }
  }
  return new TileGrid(width, height, tiles);
}

/** Flat, empty land, all of it owned. */
export function makeGrid(width: number, height: number, defaultZ = 112): TileGrid {
  return flatGrid(width, height, defaultZ, 0);
}

/** Flat, empty land shaped like a park: owned except for a two-tile border. */
export function makeParkGrid(width = 48, height = 48, defaultZ = 112): TileGrid {
  return flatGrid(width, height, defaultZ, 2);
}

function straight(type: number, beginZ = 0, endZ = 0): TrackSegmentInfo {
  return { type, beginZ, endZ, endX: 0, endY: 0, beginDirection: 0, endDirection: 0, elements: [{ x: 0, y: 0, z: 0 }] };
}

/** Geometry of the basic pieces: flat, stations, gentle slopes and small turns. */
export function makeOfflineSegments(): Map<number, TrackSegmentInfo> {
  const segs: TrackSegmentInfo[] = [
    straight(E.FLAT),
    straight(E.END_STATION),
    straight(E.BEGIN_STATION),
    straight(E.MIDDLE_STATION),
    straight(E.UP_25, 0, 16),
    straight(E.FLAT_TO_UP_25, 0, 8),
    straight(E.UP_25_TO_FLAT, 0, 8),
    straight(E.DOWN_25, 16, 0),
    straight(E.FLAT_TO_DOWN_25, 8, 0),
    straight(E.DOWN_25_TO_FLAT, 8, 0),
    {
      type: E.LEFT_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: -32,
      beginDirection: 0,
      endDirection: 3,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: -32, z: 0 }],
    },
    {
      type: E.RIGHT_QUARTER_TURN_3_TILES,
      beginZ: 0,
      endZ: 0,
      endX: -32,
      endY: 32,
      beginDirection: 0,
      endDirection: 1,
      elements: [{ x: 0, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, { x: -32, y: 32, z: 0 }],
    },
  ];
  return new Map(segs.map((s) => [s.type, s]));
}

/** A plain chain-lift coaster that supports `supportedTypes` (the basic pieces when left out). */
export function makeOfflineSpec(supportedTypes: number[] = [...makeOfflineSegments().keys()]): CoasterRideSpec {
  return {
    rideType: 52,
    rideObject: 0,
    hasTrack: true,
    isCoaster: true,
    supportedTrackTypes: supportedTypes,
    modes: [1],
    defaultMode: 1,
    liftSpeedMin: 4,
    liftSpeedMax: 8,
    liftSpeedDefault: 5,
    minCarsPerTrain: 1,
    maxCarsPerTrain: 6,
    maxHeight: 20,
    clearanceHeight: 4,
    flags: {
      chainLift: true,
      steepLift: false,
      bankedCurves: false,
      brakes: false,
      blockBrakes: false,
      boosters: false,
      verticalLoop: false,
      corkscrew: false,
      steepSlopes: false,
      helix: false,
    },
  };
}
