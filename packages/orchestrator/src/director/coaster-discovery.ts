import { isHeartline, isLaunchShuttle } from "../coaster/special-layouts.ts";
import type { CoasterRideSpec, TrackSegmentInfo } from "@neuro-coaster/protocol";
import { getSupportedMacroElements, supportsStationLaunch } from "../coaster/catalog.ts";

/** Describe actual builder choices, without predicting ratings or a guaranteed fit. */
export function designTraits(spec: CoasterRideSpec, segments: Map<number, TrackSegmentInfo>) {
  if (isHeartline(spec)) return { loops: false, traits: ["reversing transfers", "single or double heartline rolls"] };
  if (isLaunchShuttle(spec)) return { loops: false, traits: ["straight launch shuttle", "leave room for a vertical spike"] };
  const ids = getSupportedMacroElements(spec, segments).map(m => m.id);
  const has = (prefix: string) => ids.some(id => id.startsWith(prefix));
  const drive = supportsStationLaunch(spec) ? "station launch" : spec.flags.poweredTrains ? "powered trains" :
    has("booster") ? "boosters" : has("lift_curved") ? "curved lift" : has("lift_steep") ? "steep lift" : "";
  const feature = has("helix") ? "helix for compact climbs or descents" :
    has("turn_left_90_tight") || has("banked_turn_left_90_tight") ? "tight turns for narrow plots" :
    has("turn_left_90_wide") ? "wide turns for open ground" : "";
  const drop = has("drop_vertical") ? "vertical drops" : has("drop_steep") ? "steep drops for hillsides" :
    has("corkscrew") ? "corkscrews" : "";
  return { loops: has("vertical_loop"), traits: [drive, feature, drop].filter(Boolean).slice(0, 2) };
}

/** Count site searches, never catalog pages or insufficient funds. */
export class SavedDesignMisses {
  private misses = 0;
  private park?: string;
  private tick = 0;

  observe(park: string, tick: number, noFit: boolean) {
    if (!noFit || this.park !== park || tick < this.tick) this.misses = 0;
    this.park = park;
    this.tick = tick;
    return noFit && ++this.misses % 5 === 2;
  }
}
