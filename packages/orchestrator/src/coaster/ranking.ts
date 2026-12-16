import { dirDelta, TILE_SIZE } from "@neuro-coaster/protocol";
import type { TrackHead } from "../solver/track-walker.ts";
import type { MacroElementDef, WalkedMacro } from "./catalog.ts";

/** Where the draft stands when the next elements are ranked. */
export interface RankingState {
  /** Sections added after the station. */
  userSections: number;
  /** Simulated speed at the track head. */
  headSpeedMph: number;
  /** Track head height above the station, in world Z units. */
  headHeightRelZ: number;
}

/** Below this the train needs a drop before anything else, if it has height to spend. */
const SLOW_MPH = 14;
/** From this speed up there is energy for hills, banked turns and inversions. */
const FAST_MPH = 20;
/** Height above the station (world Z) that counts as "has height to spend". */
const HAS_HEIGHT_Z = 8;

function score(m: MacroElementDef, s: RankingState): number {
  // Straight out of the station: if station-launched at speed, head into hills/elements; otherwise climb or power out.
  if (s.userSections === 0) {
    if (s.headSpeedMph >= FAST_MPH) {
      if (m.category === "hill") return 115;
      if (m.category === "inversion") return 110;
      if (m.id.startsWith("banked_")) return 105;
      if (m.category === "straight") return 95;
      if (m.category === "turn") return 85;
      if (m.category === "helix") return 80;
      return 30;
    }
    if (m.category === "lift") return m.id === "lift_medium" ? 120 : m.id === "lift_short" ? 115 : 105;
    if (m.id === "booster_3") return 95;
    if (m.category === "hill") return 88;
    if (m.category === "straight") return 80;
    if (m.category === "turn") return 70;
    return 10;
  }

  // Slow and high: drop.
  if (s.headSpeedMph < SLOW_MPH && s.headHeightRelZ > HAS_HEIGHT_Z) {
    if (m.id === "drop_vertical_hold" && s.headHeightRelZ >= 208) return 126;
    if (m.id === "drop_vertical" && s.headHeightRelZ >= 224) return 125;
    if (m.id === "drop_steep_medium") return 120;
    if (m.id.startsWith("drop_gentle_long_")) return 118;
    if (m.id === "drop_gentle_medium") return 115;
    if (m.id === "drop_gentle_short") return 110;
    if (m.id === "drop_steep_tall") return 105;
    if (m.category === "turn") return 85;
    if (m.category === "lift") return 75;
    if (m.category === "straight") return 65;
    return 20;
  }

  // Fast: spend the speed on the exciting elements.
  if (s.headSpeedMph >= FAST_MPH) {
    if (m.category === "inversion") return 112;
    if (m.id.startsWith("banked_")) return 108;
    if (m.category === "hill") return 104;
    if (m.category === "helix") return 95;
    if (m.category === "turn") return 88;
    if (m.id === "s_bend_left" || m.id === "s_bend_right") return 82;
    if (m.id === "on_ride_photo") return 78;
    if (m.category === "brakes") return 72;
    if (m.category === "drop") return 68;
    if (m.category === "straight") return 60;
    return 45;
  }

  // In between: regain height or steer.
  if (m.category === "lift") return 95;
  if (m.category === "turn") return 90;
  if (m.category === "drop") return 85;
  if (m.category === "hill") return 80;
  if (m.category === "straight") return 70;
  return 50;
}

/**
 * Orders macro elements by how well they suit the draft right now. Only the
 * first few that also fit and simulate cleanly are offered, so a new macro
 * needs a sensible score here to be seen.
 */
export function rankMacroCandidates(macros: readonly MacroElementDef[], state: RankingState): MacroElementDef[] {
  const ranked = [...macros].sort((a, b) => score(b, state) - score(a, state));
  const inversions = ranked.filter((m) => m.category === "inversion");
  if (state.headSpeedMph < FAST_MPH || inversions.length <= 4) return ranked;

  // Rotate large inversion palettes between sections so the same rolls do not
  // always displace loops and corkscrews. Keep the best turn pair in reach.
  let index = state.userSections % inversions.length;
  const rotated = ranked.map((m) => m.category === "inversion" ? inversions[index++ % inversions.length]! : m);
  const turns = rotated.filter((m) => m.category === "turn").slice(0, 2);
  const rest = rotated.filter((m) => !turns.includes(m));
  rest.splice(4, 0, ...turns);
  return rest;
}

/** Prefer an actual gain in distance, allowing a turn to spend a few tiles
 * getting pointed home. Look ahead one short straight to judge the exit. */
export function returnScore(head: TrackHead, origin: TrackHead, walk: WalkedMacro): number {
  const { next, macro } = walk;
  if (macro.category === "lift" || macro.category === "brakes") return 0;
  const distance = (point: TrackHead) => Math.hypot(origin.x - point.x, origin.y - point.y) / TILE_SIZE;
  const before = distance(head);
  const after = distance(next);
  if (!after) return next.direction === origin.direction ? before : 0;
  const facing = (point: TrackHead) => {
    const { dx, dy } = dirDelta(point.direction);
    return ((origin.x - point.x) * dx + (origin.y - point.y) * dy) / (TILE_SIZE * distance(point));
  };
  if (!before) return 0;
  const gain = before - after;
  const turn = facing(next) - facing(head);
  // A quarter turn can be the first half of a U-turn when the station is behind.
  if (facing(next) < 0 && turn < 0.5) return 0;
  // Favour shaped track over repeatedly extending the return with flat tiles.
  const score = gain + 4 * turn;
  return macro.category === "straight" ? Math.min(score, 0.1) : score;
}
