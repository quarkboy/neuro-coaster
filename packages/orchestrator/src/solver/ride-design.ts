import { CLEARANCE_Z, RideType as R, TrackElemType as E, dirDelta, manhattan, pointKey, tileKey, worldToTile, type TrackSegmentInfo } from "@neuro-coaster/protocol";
import { addStationDoors, stationPieces, chairlift, layout, maze, tower, towerTypes, type CustomRideLayout } from "./custom-rides.ts";
import { MinHeap } from "./min-heap.ts";
import { walkTrack } from "./track-walker.ts";

// Tokens name the actual construction buttons. Each sloped piece specifies
// its incoming and outgoing pitch. A section can be as short as two ramps.
// The ids are TrackElemType values.
type Piece = [id: number, from?: number, to?: number];
const pieces: Record<string, Piece> = {
  flat:[0], up:[6,0,1], climb:[4,1,1], crest:[9,1,0], down:[12,0,-1], drop:[10,-1,-1], valley:[15,-1,0],
  steepen:[7,1,2], steep:[5,2,2], ease:[8,2,1], dive:[13,-1,-2], plunge:[11,-2,-2], pullout:[14,-2,-1],
  wideL:[16], wideR:[17], sL:[38], sR:[39], left:[42], right:[43], tightL:[50], tightR:[51],
  brakes:[99], waterfall:[112], rapids:[113], photo:[114], whirlpool:[120], reverser:[172], tunnel:[173],
  holeA:[201], holeB:[202], holeC:[203], holeD:[204], holeE:[205],
  toDiagL:[133], toDiagR:[134], fromDiagL:[135], fromDiagR:[136], diag:[141],
  diagClimb:[142,1,1], diagUp:[144,0,1], diagCrest:[147,1,0],
  diagDrop:[148,-1,-1], diagDown:[150,0,-1], diagValley:[153,-1,0],
};
for (const [prefix, first] of [
  ["wide",34],["turn",46],["bank",217],["wideBank",221],["toDiag",293],["fromDiag",297],
] as const) {
  for (const [i, suffix] of ["UpL","UpR","DownL","DownR"].entries()) {
    const pitch = i < 2 ? 1 : -1;
    pieces[prefix + suffix] = [first + i, pitch, pitch];
  }
}

export const slidePieces = [0,4,5,6,7,8,9,10,11,12,13,14,15,16,17,38,39,42,43];

const railRides = new Set<number>([R.MINIATURE_RAILWAY, R.MONORAIL, R.SUSPENDED_MONORAIL]);
const largeCurveRides = new Set<number>([...railRides, R.BOAT_HIRE, R.GO_KARTS]);

const DIAGONAL_PIECES = new Set<number>([
  E.LEFT_EIGHTH_TO_DIAG, E.RIGHT_EIGHTH_TO_DIAG, E.LEFT_EIGHTH_TO_ORTHOGONAL, E.RIGHT_EIGHTH_TO_ORTHOGONAL, E.DIAG_FLAT,
]);
const GOLF_HOLES = new Set<number>([
  E.MINI_GOLF_HOLE_A, E.MINI_GOLF_HOLE_B, E.MINI_GOLF_HOLE_C, E.MINI_GOLF_HOLE_D, E.MINI_GOLF_HOLE_E,
]);
/** Level pieces tried when closing a circuit, smallest turns first. */
const RETURN_PIECES = [
  E.FLAT, E.RIGHT_QUARTER_TURN_1_TILE, E.LEFT_QUARTER_TURN_1_TILE, E.RIGHT_QUARTER_TURN_3_TILES,
  E.LEFT_QUARTER_TURN_3_TILES, E.RIGHT_QUARTER_TURN_5_TILES, E.LEFT_QUARTER_TURN_5_TILES, E.S_BEND_LEFT, E.S_BEND_RIGHT,
];

function palette(type: number, supported: readonly number[]): Map<string, Piece> {
  const result = new Map<string, Piece>();
  for (const [key, piece] of Object.entries(pieces)) {
    // OpenRCT2 groups these descriptors under flat, but only enables
    // the large-curve buttons on these five non-coaster types.
    if (DIAGONAL_PIECES.has(piece[0]) ? !largeCurveRides.has(type) : !supported.includes(piece[0])) continue;
    result.set(key.toLowerCase(), piece);
    const index = slidePieces.indexOf(piece[0]);
    if (type === R.DINGHY_SLIDE && index >= 0) result.set("tube-" + key.toLowerCase(), [68 + index, piece[1], piece[2]]);
  }
  return result;
}

export function designHelp(type: number, supported: readonly number[]): string {
  if (towerTypes.has(type)) return "design = number of tower sections (1–30). Bases and station doors are automatic.";
  if (type === R.MAZE) return "design = half-tile moves N E S W, e.g. EEESSWWWSSEEE. Start by the west door, finish on an east wall. Backtrack to branch. @W moves west without carving, -W fills the current cell while retreating west.";
  return [
    "design = space-separated pieces after a westbound station. Optional first token station2 through station12.",
    type === R.CHAIRLIFT ? "End level. The second station is added automatically." :
      "Return to the start heading west, level at station height. Append auto for a straight/turn return.",
    railRides.has(type) ? "Use stop once on a level straight to add a second station." : "",
    type === R.BOAT_HIRE ? "Use station3 alone for a free-roaming dock." : "",
    supported.includes(E.FLAT_TO_UP_25) ? "Example hill: up climb crest down drop valley. Use climb/drop between ramps." : "",
    "Pieces: " + [...palette(type, supported).keys()].join(" "),
  ].filter(Boolean).join(" ");
}

type Segments = Map<number, TrackSegmentInfo>;
const origin = { x: 0, y: 0, z: 0, direction: 0 };

/** Search only level track. Keep the authored prefix and both doorways clear. */
function closeCircuit(design: CustomRideLayout, supported: readonly number[], segments: Segments): void {
  const prefix = walkTrack(design.trackElements.map(p => p.type), segments, origin)!;
  const blocked = new Set(design.entranceElements.map(h => tileKey(h.tileX, h.tileY)));
  for (const hut of design.entranceElements) {
    const {dx,dy} = dirDelta(hut.direction);
    blocked.add(tileKey(hut.tileX - dx, hut.tileY - dy));
  }
  for (const piece of prefix.pieces) for (const t of piece.tiles) {
    if (t.lowZ < CLEARANCE_Z && t.highZ > 0) blocked.add(pointKey(t));
  }
  const choices = RETURN_PIECES.filter(t => supported.includes(t));
  const start = { head: prefix.end, route: [] as number[], occupied: blocked, f: 0 };
  const queue = new MinHeap<typeof start>();
  queue.push(start);
  const seen = new Set<string>();
  while (queue.size && seen.size < 3000) {
    const { head, route, occupied } = queue.pop()!;
    if (!head.x && !head.y && !head.direction) {
      design.trackElements.push(...route.map(type => ({type})));
      return;
    }
    const state = pointKey(head) + "," + head.direction;
    if (seen.has(state) || route.length >= 48) continue;
    seen.add(state);
    for (const type of choices) {
      const next = walkTrack([type], segments, head);
      if (!next) continue;
      const tiles = next.pieces[0]!.tiles.map(pointKey);
      if (tiles.some(tile => occupied.has(tile))) continue;
      const distance = manhattan(next.end, origin);
      queue.push({ f: route.length + 1 + distance / 48, head: next.end, route: [...route,type], occupied: new Set([...occupied,...tiles]) });
    }
  }
  throw new Error("No short return found. Leave more space before auto.");
}

export function draftTokens(type: number, supported: readonly number[]): string[] {
  if (towerTypes.has(type)) return ["section"];
  if (type === R.MAZE) return ["e","s","w","n","@e","@s","@w","@n","-e","-s","-w","-n"];
  return [...palette(type, supported).keys(), ...(railRides.has(type) ? ["stop"] : [])];
}

/** Partial designs may end mid-slope, mid-diagonal or inside a maze. */
export function designRide(type: number, input: string, supported: readonly number[], segments: Segments, partial = false): CustomRideLayout {
  const text = input.trim().toLowerCase();
  if ((!partial && !text) || text.length > 1500) throw new Error("Supply a design of 1–1500 characters.");
  if (towerTypes.has(type)) {
    if (partial && text === "0") return tower(type, 0);
    if (!/^([1-9]|[12][0-9]|30)$/.test(text)) throw new Error(designHelp(type, supported));
    return tower(type, Number(text));
  }
  if (type === R.MAZE) {
    const moves = text.replace(/\s/g,"");
    if (moves.length > 160) throw new Error("Use at most 160 maze moves.");
    return maze(moves, partial);
  }
  const tokens = text.split(/[\s,]+/);
  const station = /^station([2-9]|1[0-2])$/.exec(tokens[0]!);
  if (station) tokens.shift();
  const length = station ? Number(station[1]) : type === R.MINI_GOLF ? 2 : 4;
  const auto = tokens.at(-1) === "auto";
  if (auto) tokens.pop();
  if (tokens.length > 128 || (!partial && !tokens.length && type !== R.BOAT_HIRE)) throw new Error("Supply 1–128 track pieces.");
  const menu = palette(type, supported);
  let pitch = 0, diagonal = false;
  const stop = tokens.indexOf("stop");
  const route = tokens.flatMap((token, i) => {
    if (railRides.has(type) && token === "stop") {
      if (!i || i !== stop || pitch || diagonal) throw new Error("Place one extra station on level orthogonal track.");
      return stationPieces(length);
    }
    const piece = menu.get(token);
    if (!piece) throw new Error(`Unknown piece ${token}. ${designHelp(type,supported)}`);
    const [id, from = 0, to = 0] = piece;
    const segment = segments.get(id);
    if (!segment || pitch !== from || diagonal !== Boolean(segment.beginDirection & 4)) {
      throw new Error(`Piece ${i+1} (${token}) cannot follow that slope or heading.`);
    }
    diagonal = Boolean(segment.endDirection & 4);
    pitch = to;
    return id;
  });
  if (!partial && (pitch || diagonal)) throw new Error("Finish level and facing a cardinal direction.");
  if (!partial && type === R.MINI_GOLF && !route.some(t => GOLF_HOLES.has(t))) throw new Error("Include a golf hole.");
  if (route.filter(t => t === E.ON_RIDE_PHOTO).length > 1) throw new Error("Only one photo section per ride.");
  const design = layout(type, "Custom course", length, route);
  const walked = walkTrack(design.trackElements.map(p => p.type), segments, origin);
  if (!walked) throw new Error("Missing track geometry.");
  const { x,y,z,direction } = walked.end;
  if (stop >= 0) {
    const second = walked.pieces[length + stop]!;
    addStationDoors(design,worldToTile(second.x),worldToTile(second.y),second.z,second.direction,length);
  }
  // The designer can cross an earlier track at height, but cannot build
  // another track through a tile already occupied at the same elevation.
  const occupied = new Set<string>();
  for (const [i,piece] of walked.pieces.entries()) {
    // Consecutive diagonals deliberately share the end tile.
    const onDiagonal = segments.get(design.trackElements[i]!.type)!.beginDirection & 4;
    for (const t of onDiagonal ? piece.tiles.slice(1) : piece.tiles) {
      const key = [t.x,t.y,t.lowZ].join(",");
      if (occupied.has(key)) throw new Error(`Track overlaps at (${t.x},${t.y}).`);
      occupied.add(key);
    }
  }
  if (partial) return design;
  if (type === R.CHAIRLIFT) return chairlift(route,worldToTile(x),worldToTile(y),z,direction,length);
  if (!route.length) return design;
  if (z) throw new Error(`Balance climbs and drops. Current height difference is ${z}.`);
  if (auto) closeCircuit(design,supported,segments);
  else if (x || y || direction) throw new Error(`End at (${worldToTile(x)},${worldToTile(y)}) facing ${"WSEN"[direction]}. Return to (0,0) west or append auto.`);
  return design;
}
