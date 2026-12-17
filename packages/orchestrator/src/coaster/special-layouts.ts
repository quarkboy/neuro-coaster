import { RideMode, RideType, TrackElemType as E, type CoasterRideSpec } from "@neuro-coaster/protocol";
import type { MacroElementDef } from "./catalog.ts";

/**
 * The mode and launch speed setting for the three launch tracks that return
 * backwards to the original platform. Undefined for every other coaster.
 */
export function shuttleSettings(spec: CoasterRideSpec) {
  switch (spec.rideType) {
    case RideType.INVERTED_IMPULSE_COASTER:
      return { mode: RideMode.POWERED_LAUNCH, speed: 22 };
    case RideType.REVERSE_FREEFALL_COASTER:
      // RideCreateAction's setting. The length of the straight varies the launch instead.
      return { mode: RideMode.LIM_POWERED_LAUNCH, speed: 12 };
    case RideType.AIR_POWERED_VERTICAL_COASTER:
      return { mode: RideMode.POWERED_LAUNCH, speed: 34 };
  }
}

export function isLaunchShuttle(spec: CoasterRideSpec) {
  return !!shuttleSettings(spec);
}

/** LIM launches have no speed control in the ride window. */
export function hasFixedLaunch(spec: CoasterRideSpec) {
  return shuttleSettings(spec)?.mode === RideMode.LIM_POWERED_LAUNCH;
}

export function isHeartline(spec: CoasterRideSpec) {
  return spec.rideType === RideType.HEARTLINE_TWISTER_COASTER;
}

export function usesSpecialLayout(spec: CoasterRideSpec) {
  return isLaunchShuttle(spec) || isHeartline(spec);
}

const track = (type: number) => ({ type });
const repeat = (type: number, count: number) => Array.from({ length: count }, () => track(type));

const impulse: MacroElementDef[] = [8, 10].map(height => ({
  id: `impulse_spike_${height}`,
  label: `Launch shuttle with a ${height}-piece vertical spike`,
  category: "lift",
  pieces: [track(E.FLAT), track(E.FLAT_TO_UP_25), track(E.UP_25_TO_UP_60), track(E.UP_60_TO_UP_90),
    ...repeat(E.UP_90, height)],
}));

function towers(prefix: string, sizes: number[][]): MacroElementDef[] {
  return sizes.map(([run, height]) => ({
    id: `${prefix}_${run}_${height}`,
    label: `${run}-tile launch straight, ${height}-section vertical tower`,
    category: "lift",
    pieces: [...repeat(E.FLAT, run), track(E.REVERSE_FREEFALL_SLOPE), ...repeat(E.REVERSE_FREEFALL_VERTICAL, height)],
  }));
}

const freefall = towers("freefall", [[14, 5], [18, 7], [22, 9]]);
const air = towers("air", [[1, 6], [3, 8], [7, 10]]);

// Transfer up reverses over the four station tiles. The upper track
// climbs 144 Z, descends 80 Z, then transfers down and loses the last
// 64 Z on the approach to the rolls. Each roll spans six straight tiles.
function heartlineCircuit(rolls: number[]): MacroElementDef {
  const lift = [E.FLAT_TO_UP_25, E.UP_25_TO_UP_60, E.UP_60, E.UP_60_TO_UP_25, E.UP_25_TO_FLAT];
  const drop = [E.FLAT_TO_DOWN_25, E.DOWN_25_TO_DOWN_60, E.DOWN_60_TO_DOWN_25, E.DOWN_25_TO_FLAT];
  const hands = rolls.map(t => t === E.LEFT_HEARTLINE_ROLL ? "left" : "right");
  return {
    id: "heartline_" + hands.join("_"),
    label: "Reversing lift and dive, " + hands.join(" then ") + (rolls.length === 1 ? " roll" : " rolls"),
    category: "inversion",
    pieces: [
      track(E.HEARTLINE_TRANSFER_UP), ...lift.map(type => ({ type, hasChain: true })),
      ...drop.map(track), ...repeat(E.FLAT, rolls.length * 6), track(E.HEARTLINE_TRANSFER_DOWN),
      track(E.FLAT_TO_DOWN_25), ...repeat(E.DOWN_25, 3), track(E.DOWN_25_TO_FLAT), ...rolls.map(track),
    ],
  };
}

const heartline = [E.LEFT_HEARTLINE_ROLL, E.RIGHT_HEARTLINE_ROLL].flatMap(hand => [
  heartlineCircuit([hand]),
  heartlineCircuit([hand, hand === E.LEFT_HEARTLINE_ROLL ? E.RIGHT_HEARTLINE_ROLL : E.LEFT_HEARTLINE_ROLL]),
]);

export function specialLayouts(spec: CoasterRideSpec): MacroElementDef[] {
  const mode = shuttleSettings(spec)?.mode ?? RideMode.CONTINUOUS_CIRCUIT;
  const supported = new Set(spec.supportedTrackTypes);
  if (!spec.modes.includes(mode) || ![E.BEGIN_STATION, E.MIDDLE_STATION, E.END_STATION].every(t => supported.has(t))) return [];
  const layouts = isHeartline(spec) ? heartline :
    spec.rideType === RideType.INVERTED_IMPULSE_COASTER ? impulse :
    spec.rideType === RideType.REVERSE_FREEFALL_COASTER ? freefall :
    spec.rideType === RideType.AIR_POWERED_VERTICAL_COASTER ? air : [];
  return layouts.filter(m => m.pieces.every(p => supported.has(p.type)));
}
