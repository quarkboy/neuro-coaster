import {
  DIR_DELTAS, dirDelta, tileKey, RideType, TrackElemType as E, type TileXY,
} from "@neuro-coaster/protocol";
import { groundTopZ, hasWater, type TileGrid } from "../world/tile-grid.ts";
import type { Td6EntranceElement } from "./td6.ts";

/** Generated in memory. The motor must never look for these in the saved design list. */
export interface CustomRideLayout {
  kind: "custom_ride";
  name: string;
  rideType: number;
  trackElements: Array<{ type: number; mazeX?: number; mazeY?: number; mode?: number; undoMode?: number; direction?: number }>;
  entranceElements: Td6EntranceElement[];
}

export function stationPieces(length: number): number[] {
  return [E.BEGIN_STATION, ...Array<number>(length - 2).fill(E.MIDDLE_STATION), E.END_STATION];
}

export function layout(rideType: number, name: string, length: number, circuit: number[]): CustomRideLayout {
  return {
    kind: "custom_ride", name, rideType,
    trackElements: [...stationPieces(length), ...circuit].map((type) => ({ type })),
    // Heading west, turn south after the station. Both huts sit north of the station.
    entranceElements: [
      { tileX: 0, tileY: -1, zUnits: 0, direction: 1, isExit: false },
      { tileX: 1 - length, tileY: -1, zUnits: 0, direction: 1, isExit: true },
    ],
  };
}

export function customRideLayouts(rideType: number): CustomRideLayout[] {
  const turn = E.RIGHT_QUARTER_TURN_1_TILE;
  const flat = E.FLAT;
  switch (rideType) {
    case RideType.MINI_GOLF: {
      const a = E.MINI_GOLF_HOLE_A, b = E.MINI_GOLF_HOLE_B, c = E.MINI_GOLF_HOLE_C;
      // Straight holes span two tiles. Balance the opposite fairways around the station.
      return [
        layout(rideType, "Mini Golf - 3 holes", 2, [turn, a, turn, b, turn, c, turn]),
        layout(rideType, "Mini Golf - 6 holes", 2, [a, turn, b, c, turn, a, b, turn, c, flat, flat, turn]),
      ];
    }
    case RideType.GO_KARTS: {
      const bend = E.RIGHT_QUARTER_TURN_3_TILES;
      const side = [flat, flat, flat];
      const chicane = [E.S_BEND_LEFT];
      return [
        layout(rideType, "Go Karts - Sprint", 4, [
          turn, ...side, turn, flat, flat, flat, flat, turn, ...side, turn,
        ]),
        layout(rideType, "Go Karts - Chicane", 4, [
          bend, ...chicane, bend, flat, flat, flat, flat, bend, ...chicane, bend,
        ]),
      ];
    }
    case RideType.BOAT_HIRE:
      return [3, 5].map((length) => layout(rideType, `Boat Hire - ${length} tile dock`, length, []));
    default:
      return otherLayouts(rideType);
  }
}

function openWater(grid: TileGrid, x: number, y: number, water: number): boolean {
  const tile = grid.get(x, y);
  return !!tile && tile.owned && hasWater(tile) && tile.waterHeight === water && groundTopZ(tile) <= water &&
    !tile.hasTrack && !tile.hasEntrance && !tile.hasPath && !tile.hasScenery && !tile.wallEdges;
}

/** Fast footprint check for site ranking, including departure and return tiles. */
export function dockHeight(grid: TileGrid, site: TileXY, rotation: number, length: number): number | null {
  const { dx, dy } = dirDelta(rotation);
  const water = grid.get(site.x, site.y)?.waterHeight;
  if (!water) return null;
  for (let i = -1; i <= length; i++) {
    if (!openWater(grid, site.x + dx * i, site.y + dy * i, water)) return null;
  }
  return water;
}

/** An otherwise valid dock can cut a narrow channel in two. Check the return
 * route with the whole proposed station and its huts removed from the lake. */
export function boatCanReturn(
  grid: TileGrid, site: TileXY, rotation: number, length: number, water: number, huts: TileXY[],
): boolean {
  const { dx, dy } = dirDelta(rotation);
  const seen = new Set(huts.map((h) => tileKey(h.x, h.y)));
  for (let i = 0; i < length; i++) seen.add(tileKey(site.x + i * dx, site.y + i * dy));
  const queue = [{ x: site.x + length * dx, y: site.y + length * dy }];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (current.x === site.x - dx && current.y === site.y - dy) return true;
    for (const step of DIR_DELTAS) {
      const x = current.x + step.dx;
      const y = current.y + step.dy;
      const key = tileKey(x, y);
      if (seen.has(key)) continue;
      seen.add(key);
      if (openWater(grid, x, y, water)) queue.push({ x, y });
    }
  }
  return false;
}

const R = RideType;
function rideLabel(type: number): string {
  const key = Object.keys(R).find(k => R[k as keyof typeof R] === type)!;
  return key.split("_").map(word => word[0] + word.slice(1).toLowerCase()).join(" ");
}
export const towerTypes = new Set<number>([R.OBSERVATION_TOWER, R.LAUNCHED_FREEFALL, R.ROTO_DROP, R.LIFT]);

export function tower(type: number, sections: number): CustomRideLayout {
  const lift = type === R.LIFT;
  const top = 12 + sections * 4;
  return {
    kind: "custom_ride", name: `${rideLabel(type)} - ${sections} section${sections === 1 ? "" : "s"}`, rideType: type,
    trackElements: [66, ...Array<number>(sections).fill(67), ...(lift ? [66] : [])].map(type => ({ type })),
    entranceElements: [
      { tileX: -1, tileY: -2, zUnits: 0, direction: 1, isExit: false },
      { tileX: 1, tileY: -2, zUnits: 0, direction: 1, isExit: true },
      ...(lift ? [
        { tileX: 1, tileY: 2, zUnits: top, direction: 3, isExit: false },
        { tileX: -1, tileY: 2, zUnits: top, direction: 3, isExit: true },
      ] : []),
    ],
  };
}

/** Maze coordinates are half tiles. Revisit cells to branch off a corridor. */
export function maze(moves: string, partial = false): CustomRideLayout {
  let x = 0, y = 0;
  const trackElements = [{ type: 101, mazeX: x, mazeY: y, direction: 0, mode: 0, undoMode: 0 }];
  const cells = new Map([[tileKey(0,0), new Set<string>()]]);
  let mode = 0;
  for (const move of moves) {
    if ((move === "@" || move === "-") && !mode) {
      mode = move === "@" ? 1 : 2;
      continue;
    }
    const direction = "wsen".indexOf(move);
    if (direction < 0) throw new Error("Maze moves must be N E S W.");
    const { dx, dy } = dirDelta(direction);
    const from = tileKey(x,y), to = tileKey(x + dx, y + dy);
    if (mode && !cells.has(to)) throw new Error("Move or fill toward an existing maze cell.");
    // A fill erases every wall opening at the old cell. Keep live moves
    // reversible with one native build, move or fill in the other direction.
    const undoMode = mode === 2 ? 0 : cells.has(to) ? 1 : 2;
    if (partial && !mode && cells.has(to) && !cells.get(from)!.has(to)) {
      throw new Error("Use @ to cross to an existing cell without changing the wall.");
    }
    if (partial && mode === 2 && (cells.get(from)!.size !== 1 || !cells.get(from)!.has(to))) {
      throw new Error("Fill a dead end toward its open neighbour.");
    }
    if (mode === 2) {
      if (!x && !y) throw new Error("Leave the maze entrance open.");
      for (const other of cells.get(from)!) cells.get(other)!.delete(from);
      cells.delete(from);
    } else if (!mode) {
      if (!cells.has(to)) cells.set(to,new Set());
      cells.get(to)!.add(from);
      cells.get(from)!.add(to);
    }
    x += dx;
    y += dy;
    trackElements.push({ type: 101, mazeX: x, mazeY: y, direction, mode, undoMode });
    mode = 0;
  }
  if (mode) throw new Error("Supply a direction after @ or -.");
  if (!partial && x % 2 === 0) throw new Error("Finish at an east wall (odd X).");
  const exitX = Math.floor(x / 2) + 1, exitY = Math.floor(y / 2);
  const reached = new Set([tileKey(0,0)]);
  for (const cell of reached) for (const other of cells.get(cell)!) reached.add(other);
  if (reached.size !== cells.size) throw new Error("Filling a cell disconnected part of the maze.");
  if (!partial && trackElements.some(p => {
    if (!cells.has(tileKey(p.mazeX, p.mazeY))) return false;
    const tx = Math.floor(p.mazeX / 2), ty = Math.floor(p.mazeY / 2);
    return (tx === -1 && ty === 0) || (tx === exitX && ty === exitY);
  })) throw new Error("Leave room outside the west entrance and east exit.");
  return {
    kind: "custom_ride", name: "Winding maze", rideType: R.MAZE, trackElements,
    entranceElements: [
      { tileX: -1, tileY: 0, zUnits: 0, direction: 2, isExit: false },
      { tileX: exitX, tileY: exitY, zUnits: 0, direction: 0, isExit: true },
    ],
  };
}

export function chairlift(route: number[], x: number, y: number, z: number, direction: number, length = 3): CustomRideLayout {
  const result = layout(R.CHAIRLIFT, "Chairlift shuttle", length, [...route, ...stationPieces(length)]);
  addStationDoors(result,x,y,z,direction,length);
  return result;
}

export function addStationDoors(result: CustomRideLayout, x: number, y: number, z: number, direction: number, length: number): void {
  const along = dirDelta(direction), side = dirDelta((direction - 1) & 3);
  for (const i of [0, length - 1]) {
    result.entranceElements.push({
      tileX: x + side.dx + along.dx * i, tileY: y + side.dy + along.dy * i,
      zUnits: z / 8, direction: (direction + 1) & 3, isExit: i !== 0,
    });
  }
}

// Pick the smallest useful turn on each ride. A paired climb and drop
// keeps the station level, including on powered water rides.
function otherLayouts(type: number): CustomRideLayout[] {
  if (towerTypes.has(type)) return [tower(type, type === R.LIFT ? 1 : 5)];
  if (type === R.MAZE) return [maze("eeesswwwsseee")];
  if (type === R.CHAIRLIFT) return [chairlift([0,0,0,0,0,0], -9, 0, 0, 0)];
  let turn: number;
  let side = [0, 0];
  switch (type) {
    case R.MINIATURE_RAILWAY: case R.MONORAIL: case R.SUSPENDED_MONORAIL:
    case R.MONORAIL_CYCLES: turn = 43; break;
    case R.DINGHY_SLIDE: case R.LOG_FLUME: turn = 43; side = [6,9,12,15]; break;
    case R.SPLASH_BOATS: turn = 17; side = [6,9,12,15]; break;
    case R.RIVER_RAFTS: turn = 17; break;
    case R.RIVER_RAPIDS: turn = 51; side = [112,113,120]; break;
    case R.CAR_RIDE: case R.GHOST_TRAIN: turn = 51; side = [173,0]; break;
    case R.MONSTER_TRUCKS: case R.MINI_HELICOPTERS: case R.SUBMARINE_RIDE: turn = 51; break;
    default: return [];
  }
  return [layout(type, rideLabel(type) + " circuit", 4, [turn,...side,turn,0,0,0,0,turn,...side,turn])];
}
