import { TrackElemType, dirDelta, worldToTile, type CoasterSimResult, type RideRatingTuple } from "@neuro-coaster/protocol";
import { LATERAL_G_FATAL, LATERAL_G_WARN } from "./diagnostics.ts";
import type { CustomCoasterStationSite } from "./station-sites.ts";

/**
 * What the coaster builder tells Neuro: the result of each draft action, and
 * the short labels on the options it offers. Every sentence is a function of
 * the facts it mentions.
 *
 * `why` is always the game's own explanation, already made readable by
 * `describeEngineError`.
 */

/** Ratings as `E=6.12 I=5.40 N=3.02`, or nothing when there are none. */
export function formatRatingsShort(r: RideRatingTuple | undefined): string {
  if (!r) return "";
  const rating = (v: number): string => (v / 100).toFixed(2);
  return `E=${rating(r.excitement)} I=${rating(r.intensity)} N=${rating(r.nausea)}`;
}

/** The one thing most wrong with a simulated run, as a short warning; undefined when it is fine. */
export function simWarningLabel(sim: CoasterSimResult): string | undefined {
  if (sim.stalled) return "stalls";
  if (sim.crashed) return "crashes";
  if (sim.stationOverspeed) return "station overspeed";
  if (sim.maxLateralG > LATERAL_G_FATAL) return `fatal lat-G (${sim.maxLateralG.toFixed(1)}G)`;
  if (sim.maxLateralG > LATERAL_G_WARN) return `high lat-G (${sim.maxLateralG.toFixed(1)}G)`;
  return undefined;
}

/** Describe the actual return geometry, independent of the simulated safety warning. */
export function returnAdvice(route: readonly { type: number }[], built: number): string {
  let run = 0;
  let longest = 0;
  for (const piece of route) {
    run = piece.type === TrackElemType.FLAT ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // Ignore normal brake approaches. Flag a long straight or a return that
  // would design at least a third of the entire ride on the player's behalf.
  const reason = longest >= 8 ? `${longest} straight flat tiles in a row`
    : route.length >= 20 && 2 * route.length >= built ? "long automatic return" : "";
  return reason ? ` · ${reason}` : "";
}

/** One station site in a placement menu. */
export function describeStationSite(site: CustomCoasterStationSite): string {
  const tx = worldToTile(site.origin.x);
  const ty = worldToTile(site.origin.y);
  const d = dirDelta(site.origin.direction);
  const compass = d.dx > 0 ? "East" : d.dx < 0 ? "West" : d.dy > 0 ? "South" : "North";
  const t = site.tunnel;
  const hint = t ? ` · Possible tunnel${t.crossing ? " " + t.crossing : ""} (${t.coveredTiles} covered ${t.coveredTiles === 1 ? "tile" : "tiles"}) via ${t.starterLabel} then ${t.crossingLabel}` : "";
  return `Station at (${tx},${ty}) facing ${compass}, ${site.nearestPathDist} tiles from path, ${site.openBuildTiles} clear build tiles, queue ${site.queue.length} tiles, Z=${site.origin.z}${hint}`;
}

/** Labels and previews on the options a draft offers. */
export const optionMessages = {
  /** Names of the two sections the builder adds itself. */
  stationSection: () => "Station (4 tiles)",
  returnSection: () => "Return to station",
  defaultRideName: (rideTypeName: string) => `Custom ${rideTypeName}`.slice(0, 32),
  starred: (badge: string, label: string) => `${badge} — ${label}`,
  macroPreview: (p: { exitSpeedMph: number; relHeightFt: number; pieces: number }) =>
    `exit ${Math.round(p.exitSpeedMph)} mph, ${p.relHeightFt >= 0 ? "+" : ""}${p.relHeightFt}ft, ${p.pieces} pcs`,
  closeCircuit: (pieces: number, hasBrakeRun: boolean) =>
    `Close circuit back to station (+${pieces} pcs${hasBrakeRun ? ", w/ brakes" : ""})`,
  /** Shown for the closing route when the simulation gives no ratings. */
  closePreviewFallback: (completedCircuit: boolean, exitSpeedMph: number) =>
    completedCircuit ? "circuit complete" : `exit ${Math.round(exitSpeedMph)} mph`,
  twinCircuit: (mode: "mirrored" | "offset", partnerName: string, pieces: number) =>
    `★ ${mode === "mirrored" ? "Mirrored" : "Offset"} twin of "${partnerName}" (full circuit, +${pieces} pcs)`,
};

/** One setting changed by `tune`, as it appears in the confirmation. */
export const tuneChanges = {
  mode: (mode: string) => `mode=${mode}`,
  lift: (mph: number) => `lift=${mph}mph`,
  launch: (mph: number) => `launch=${mph}mph`,
  trains: (n: number) => `trains=${n}`,
  cars: (n: number) => `cars=${n}`,
};

export const draftMessages = {
  noStationGeometry: () => "Station track segment geometry unavailable for this coaster type.",
  stationBlocked: () => "Station or departure blocked. Choose another site.",
  stationFailed: () => "Station placement failed.",
  noDeparture: () => "No usable departure remains. Station removed.",
  noSafeSpike: () => "No launch spike could safely return the train to this station.",

  invalidChoice: (choice: number, count: number) => `Invalid choice #${choice}; pick 1..${count}.`,
  placeFailed: (label: string, why: string) => `Could not place "${label}": ${why}`,
  added: (label: string, closedCircuit: boolean) => `Added ${label}${closedCircuit ? " — circuit is now closed!" : "."}`,

  shuttleComplete: () => "Shuttle track complete.",
  rollbackFailed: (why: string) => `${why}. Track rollback failed. Scrap this draft.`,
  restoreFailed: (why: string) => `${why}. Track restoration failed. Scrap this draft.`,

  nothingToUndo: () => "Nothing to undo (only the station is placed).",
  undoFailed: (why: string) => `Undo failed: ${why}`,
  undone: (sections: number, pieces: number) =>
    `Undid ${sections} section${sections === 1 ? "" : "s"} (${pieces} pieces removed).`,

  modeUnsupported: (mode: string, rideTypeName: string) => `Mode "${mode}" is not supported by ${rideTypeName}.`,
  nothingToTune: () => "No tuning parameters specified.",
  fixedLaunch: () => "Fixed launch. Choose a different length of straight to change acceleration.",
  tuneFailed: (why: string) => `Tuning failed: ${why}`,
  tuned: (applied: readonly string[], failed: readonly string[]) =>
    `Tuned coaster settings (${applied.join(", ")}).` +
    (failed.length ? ` Failed to apply ${failed.join(", ")}.` : ""),

  invalidFix: (fixId: number) => `Invalid fix_id #${fixId}; pick from currently offered fixes.`,
  fixDoesNotFit: (summary: string) => `Could not apply fix "${summary}" cleanly to the current track.`,
  fixLiftFailed: (why: string) => `Failed updating lift speed: ${why}`,
  fixRemoveFailed: (summary: string, why: string) => `Failed removing old track for fix "${summary}": ${why}`,
  fixCollided: (summary: string, why: string) => `Fix "${summary}" collided on map: ${why}`,
  fixApplied: (summary: string) => `Applied fix: ${summary}.`,

  stationOnly: () => "Cannot finish a coaster with only a station — add track elements first.",
  noReturnPath: () =>
    "Circuit is still open and no collision-free return path to the station could be routed. Undo recent elements or steer back toward the station.",
  shuttleUnsafe: () => "Shuttle did not safely return. Adjust launch speed or undo the spike.",
  noTestRun: () => "No complete test run. Check the return path and train settings, then retry or undo.",
  stationChanged: () => "Station track is missing or changed. Restore the platform before finishing or scrap this draft.",
  autoCloseFailed: (why: string) => `Could not auto-close circuit: ${why}`,
  unsafe: (problem: string) => `Coaster failed safety check before opening: ${problem}`,
  hutsFailed: (why: string) => `Failed placing entrance/exit or paths: ${why}`,
  finished: (f: {
    name: string;
    rideId: number;
    opened: boolean;
    ratings: RideRatingTuple | undefined;
    colorTheme?: string;
    syncedWith?: string;
    /** The saved design's name, or why the export was skipped; absent when none was asked for. */
    td6?: { savedAs: string } | { skipped: string };
    trainsRefused?: boolean;
  }) => {
    const statusWord = f.opened ? "opened" : "placed in test mode";
    const ratingStr = formatRatingsShort(f.ratings);
    const ratingNote = ratingStr ? ` [${ratingStr}]` : "";
    const themeNote = f.colorTheme ? ` [${f.colorTheme} theme]` : "";
    const syncNote = f.syncedWith ? ` Synchronized with "${f.syncedWith}".` : "";
    const td6Note = !f.td6
      ? ""
      : "savedAs" in f.td6
        ? ` Saved as "${f.td6.savedAs}" in the prebuilt_coaster list.`
        : ` (.td6 export skipped: ${f.td6.skipped})`;
    return `Finished & ${statusWord} custom coaster "${f.name}" (#${f.rideId})${ratingNote}${themeNote}.${syncNote}${td6Note}` +
      (f.trainsRefused ? " Train settings were not fully applied. Inspect the actual trains before relying on predictions." : "");
  },
  finishedNotOpened: (name: string, rideId: number, why: string) =>
    `Finished construction of "${name}" (#${rideId}), but status change failed: ${why}. Check rides before using update_ride or demolish_ride.`,

  scrapped: (rideName: string, rideId: number) => `Scrapped custom coaster draft "${rideName}" (#${rideId}).`,
  scrapFailed: (rideId: number, why: string) => `Failed to scrap draft #${rideId}: ${why}`,
};
