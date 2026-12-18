import { GAME_MULTIPLIERS } from "./clock.ts";
import { formatDollars } from "./currency.ts";

/**
 * What the live engine tells Neuro after it has done something, or failed to.
 *
 * Each sentence is a function of the facts it mentions, so the wording can be
 * read, compared and tested in one place. `presenter.ts` holds the longer
 * texts (briefs, reports, menus); `coaster/messages.ts` holds the coaster
 * draft's.
 *
 * Messages that are appended to another start with their own space, and say
 * so by starting with one here.
 *
 * `why` is the game's own explanation, made readable by `describeEngineError`,
 * or the text of an error caught part-way through a job.
 */

const hundredths = (value: number, digits: number): string => (value / 100).toFixed(digits);

export const rideMessages = {
  nothingToChange: () => "No ride changes specified.",
  updated: (rideId: number) => `Updated ride #${rideId}.`,
  updateFailed: (rideId: number, why: string) => `Ride #${rideId} update failed: ${why}`,
  demolished: (rideId: number) => `Demolished ride #${rideId}.`,
  demolishFailed: (rideId: number, why: string) => `Failed to demolish ride #${rideId}: ${why}`,
};

export const staffMessages = {
  fireNeedsId: () => "Could not fire staff: staff_id is required.",
  fired: (staffId: number) => `Fired staff #${staffId}.`,
  fireFailed: (staffId: number, why: string) => `Could not fire staff #${staffId}: ${why}`,
  noCostumes: () => "No entertainer costumes available in this park.",
  unknownZone: (zoneId: number) => `Unknown zone #${zoneId}.`,
  hired: (role: string, patrolsAssigned: boolean) =>
    patrolsAssigned ? `Hired a new ${role} and assigned park patrol zones.` : `Hired a new ${role}.`,
  hiredInZone: (role: string, zoneName: string) => `Hired a new ${role} patrolling ${zoneName}.`,
  hireFailed: (role: string, why: string) => `Could not hire ${role}: ${why}`,
};

export const financeMessages = {
  callFailed: (action: string, why: string | undefined) => `${action} ${why ?? "not executed"}`,
  checkBeforeRetry: (failed: readonly string[]) => `${failed.join(", ")}. Check finances before retrying successful changes.`,
  nothingToChange: () => "No financial changes provided.",
  updated: () => "Updated park finances/campaigns.",
  updateFailed: (why: string) => `Finance update failed: ${why}`,
  voucherNeedsStall: () => "For food_voucher use ride_id of an open food or drink stall. Inspect rides.",
  campaignNeedsRide: () => "Choose a ride for this campaign.",
};

export const guestMessages = {
  renamed: (guestId: number, name: string | undefined) => `Renamed guest #${guestId} to "${name}".`,
  renameFailed: (guestId: number, why: string) => `Failed to rename guest #${guestId}: ${why}`,
  notFound: (guestId: number) => `Guest #${guestId} not found in recent sample.`,
  zoneNotFound: (zoneId: number) => `Zone #${zoneId} not found.`,
  noPathInZone: (zoneName: string) => `No walkable path tiles found in ${zoneName}.`,
  noWater: () => "No water tiles found in this park.",
  dropped: (name: string) => `Dropped "${name}" into the water!`,
  dropFailed: (why: string) => `Guest drop failed: ${why}`,
  moved: (name: string, zoneName: string) => `Moved "${name}" to ${zoneName}.`,
  moveFailed: (why: string) => `Guest move failed: ${why}`,
};

export const crisisMessages = {
  noKiosks: () => "No Information Kiosks built to adjust umbrella prices.",
  umbrellasKept: () => "Kept current umbrella prices.",
  umbrellaPriceMissing: () => "Missing umbrella price.",
  umbrellasUnchanged: () => "No kiosk umbrella prices need changing.",
  umbrellasPartly: (done: number, kiosks: number) => `Updated umbrella prices at ${done} of ${kiosks} kiosks.`,
  noActiveBreakdown: () => "No active breakdown. No hire.",
  checkExitFirst: () => "Check station exit access before hiring.",
  alreadyCovered: (staffId: number) => `Existing repair coverage from mechanic #${staffId}. Check progress in rides.`,
  unnamedRide: (rideId: number) => `Ride #${rideId}`,
  umbrellasRaised: (priceTenths: number, kiosks: number) =>
    `Raised umbrella prices to ${formatDollars(priceTenths)} at ${kiosks} kiosk(s).`,
  umbrellasAfterRain: (price: number | undefined, kiosks: number) =>
    price === undefined
      ? `Restored previous umbrella prices at ${kiosks} kiosk(s).`
      : `Set umbrella prices to ${formatDollars(price)} at ${kiosks} kiosk(s).`,
  breakdownHandled: (staffMessage: string, focusedLabel?: string) =>
    focusedLabel ? `${staffMessage} ${focusedLabel}` : staffMessage,
  noCrashedRides: () => "No crashed rides found to reset.",
  crashReset: (rides: ReadonlyArray<{ id: number; name: string }>) =>
    `Closed and reset crashed ride(s): ${rides.map((r) => `"${r.name}" (#${r.id})`).join(", ")}.`,
  crashResetFailed: (why: string) => `Failed to reset crashed ride: ${why}`,
  crashLeftAsIs: (ridesReport: string) => `Left crashed ride(s) as-is.\n${ridesReport}`,
  noTransportRoutes: () => "No valid 2-station transport routes found right now.",
  acknowledged: (eventId: number) => `Event #${eventId} acknowledged.`,
};

export const clockMessages = {
  speedSet: (speed: number) => `Game speed set to ${GAME_MULTIPLIERS[speed - 1]}×.`,
  speedFailed: (why: string) => `Failed to set game speed: ${why}`,
  alreadyPaused: (paused: boolean) => `Game already ${paused ? "paused" : "running"}.`,
  pauseSet: (paused: boolean) => (paused ? "Game paused." : "Game unpaused."),
  pauseFailed: (why: string) => `Failed to toggle pause: ${why}`,
  parkSet: (open: boolean) => (open ? "Park opened." : "Park closed."),
  parkFailed: (open: boolean, why: string) => `Failed to ${open ? "open" : "close"} park: ${why}`,
};

/** What kind of thing a finished build was, for the sentence that announces it. */
export type BuiltKind = "coaster" | "transport ride" | "attraction";

export const buildMessages = {
  cameraFailed: () => " Camera refocus failed.",
  clearedFirst: (clearing: string) => ` Land cleared first (${clearing}).`,
  /** The one answer when the map changed under a proposal and the same build no longer fits there. */
  siteGone: (what: "build" | "place custom coaster station for", itemName: string, choice: number, editedBy?: string) =>
    editedBy
      ? `Could not ${what} ${itemName} at site #${choice}: the site changed (edited by ${editedBy}) and is no longer buildable.`
      : `Could not ${what} ${itemName} at site #${choice}: the site changed and is no longer buildable.`,
  cancelled: (itemName: string) => `Cancelled building ${itemName}.`,
  failed: (itemName: string, choice: number, why: string | undefined) =>
    `Could not build ${itemName} at site #${choice}: ${why ?? "unknown error"}.`,
  pathExtended: (tiles: number) => `Extended park footpath (${tiles} tiles).`,
  built: (b: {
    kind: BuiltKind;
    name: string | undefined;
    rideId: number | undefined;
    costTenths: number;
    colorTheme?: string;
  }) => {
    const what = b.kind === "attraction" ? "" : `${b.kind} `;
    const themeNote = b.colorTheme ? ` [${b.colorTheme} theme]` : "";
    return `Built and opened ${what}"${b.name}" (#${b.rideId}) for ${formatDollars(b.costTenths)}${themeNote} (already open).`;
  },
  stationFailed: (itemName: string, why: string) => `Could not place custom coaster station for ${itemName}: ${why}`,
  stationPlaced: (rideName: string, rideId: number) =>
    `Placed 4-tile station for "${rideName}" (#${rideId}) and entered COASTER_BUILDER.`,
  noDraft: () => "No active custom coaster draft.",
  needCash: (itemName: string, neededTenths: number, cashTenths: number) =>
    `Need ~${formatDollars(neededTenths)} with margin for ${itemName}, have ${formatDollars(cashTenths)}.`,
  draftOpen: () => "Finish or scrap the current ride.",
  noRideDraft: () => "No active ride draft.",
};

/** One line per site in a placement menu, and one per item in a build catalog. */
export const siteMessages = {
  playerSaved: () => " · player-saved design",
  savedLength: (metres: number | undefined) => (metres ? ` · saved length ${metres}m` : " · length unknown"),
  belowTarget: () => " · below target length",
  duplicateOption: () => " · duplicate entry, adds 0 to goal",
  reroute: (build: number, remove: number) => ` · reroute paths: build ${build}, remove ${remove} (included)`,
  withClearing: (clearing: string) => ` (${clearing}, path checked after clearing)`,
  underground: () => "underground section",
  usesRights: () => "uses construction rights",
  stationOverWater: () => "station over water",
  crossesWater: () => "crosses water",
  routeNotes: (notes: readonly unknown[]) => ` (${notes.join(", ")})`,
  draftStart: (summary: string) => `Draft start (example footprint) ${summary}`,
  duplicateEntry: (itemName: string) => `${itemName} (duplicate entry, adds 0 to goal)`,
  unaffordable: (itemName: string, minimumTenths: number, cashTenths: number) =>
    `No affordable site found for ${itemName}. Cheapest estimate including margin ~${formatDollars(minimumTenths)}, cash ${formatDollars(cashTenths)}.`,
  tooSteep: (itemName: string) =>
    `No valid site found for ${itemName}. Terrain exceeded the support limit at candidate sites. Try a different design or flatter ground.`,
  none: (itemName: string) => `No valid build sites found for ${itemName}.`,
  tryCustomCoaster: () =>
    ' Another option is start_build(category="custom_coaster"). Pick a station and route suggested sections around obstacles.',
  flatRide: (s: { x: number; y: number; pathDist: number; pathTiles?: number; elevatedZ?: number; score: number }) =>
    `Tile (${s.x},${s.y}), ${s.pathTiles === undefined ? `${s.pathDist} tiles from path` : `${s.pathTiles} new path tiles`}${s.elevatedZ !== undefined ? ` (elevated Z=${s.elevatedZ})` : ""} (site fit points=${Math.round(s.score)})`,
  design: (s: { x: number; y: number; rotation: number; pathTiles: number; pathCost: number; trackCost?: number; baseZ: number; elevated: boolean }) =>
    `Near (${s.x},${s.y}) rot=${s.rotation}, ${s.pathTiles} new path tiles (${s.trackCost === undefined ? "paths only " + formatDollars(s.pathCost) : "track + paths ~" + formatDollars(s.trackCost + s.pathCost)}), Z=${s.baseZ}${s.elevated ? " (elevated)" : ""}`,
  pathExtension: (s: { tiles: number; from: { x: number; y: number }; toward: { x: number; y: number }; costTenths: number }) =>
    `Extend ${s.tiles} path tiles from (${s.from.x},${s.from.y}) toward (${s.toward.x},${s.toward.y}) (${formatDollars(s.costTenths)})`,
  parallelTo: (partnerName: string, site: string) => `Parallel to "${partnerName}" — ${site}`,

  designOption: (d: { name: string; rideName: string; sizeX: number; sizeY: number; excitement: number }) =>
    `${d.name} (${d.rideName}, ${d.sizeX}x${d.sizeY}, saved E=${hundredths(d.excitement, 1)})`,
  coasterOption: (c: { rideName: string; maxHeightFt: number; loops: boolean; traits?: string[] }) =>
    `${c.rideName} (max ${c.maxHeightFt}ft${c.loops ? ", loops" : ""}${c.traits?.length ? ", " + c.traits.join(", ") : ""})`,
  transportOption: (rideName: string, pointToPoint = false) =>
    `${rideName} (${pointToPoint ? "2-station point-to-point transport" : "2-station transport loop"})`,
  pathOption: () => "Extend park footpath network",
};

export const cameraMessages = {
  focused: (label: string) => `Focused camera on ${label}.`,
  ride: (name: string) => `ride "${name}"`,
  guest: (name: string) => `guest "${name}"`,
  zone: (name: string) => `zone ${name}`,
  entrance: () => "park entrance",
  center: () => "park center",
};

export const landscapeMessages = {
  noSign: () => " No sign could be built.",
  signText: (text: string | undefined) => ` Text: “${text}”.`,
  signsPartly: (named: number, signs: number) => ` Updated text on ${named} of ${signs} signs. Use restyle to retry.`,
  /** `names` are "3× Fountain" style counts, most used first; `first` is the "x,y" of the first site. */
  placedSummary: (p: { names: readonly string[]; sites: number; first: string; besidePaths: number }) =>
    ` ${p.names.slice(0, 5).join(", ")}` +
    (p.names.length > 5 ? ` and ${p.names.length - 5}${p.names.length === 6 ? " other kind" : " other kinds"}` : "") +
    ` at ${p.sites}${p.sites === 1 ? " site" : " sites"} starting at (${p.first}).` +
    (p.sites > 1 ? ` ${p.besidePaths}/${p.sites} beside paths.` : ""),
  budgetTooLow: (capTenths: number, neededTenths: number) =>
    `Budget cap (${formatDollars(capTenths)}) too low (needs ${formatDollars(neededTenths)}).`,

  nothingToFurnish: (where: string) => `Nothing to furnish in ${where}.`,
  furnishFailed: (where: string, why: string | undefined) => `Could not furnish ${where}: ${why?.replace(/\.$/, "") ?? "failed"}.`,
  furnished: (f: { mode?: string; tiles: number; item: string; where: string; costTenths: number }) =>
    `${f.mode === "remove" ? "Removed" : f.mode === "restyle" ? "Restyled" : "Furnished"} ${f.tiles} tile(s) (${f.item}) in ${f.where} for ${formatDollars(f.costTenths)}.`,

  /** Decorating failed before it began; the styles are listed so the next try can name one that exists. */
  cannotDecorate: (where: string, reason: string | undefined, styles: readonly string[]) =>
    `${reason ?? `Could not decorate ${where}.`} Available styles: ${styles.join(", ")}.`,
  decorateFailed: (where: string, why: string | undefined) => `Could not decorate ${where}: ${why ?? "failed"}.`,
  decorated: (d: {
    where: string;
    style: string;
    layout?: string;
    placement?: string;
    colorTheme?: string;
    mode?: "add" | "restyle" | "recolor" | "remove";

    items: number;
    costTenths: number;
    /** The ride's Excitement before and after, in hundredths, when the game has already recalculated it. */
    excitement?: { before: number; after: number };
  }) => {
    const ratingNote = d.excitement
      ? ` (Excitement ${hundredths(d.excitement.before, 2)} -> ${hundredths(d.excitement.after, 2)})`
      : "";
    const verb = { add: "Decorated", restyle: "Restyled decorations in", recolor: "Recolored decorations in", remove: "Removed decorations from" }[d.mode ?? "add"];
    const details = [d.style, d.layout, d.placement, d.colorTheme, `${d.items} ${d.items === 1 ? "item" : "items"}`].filter(Boolean).join(", ");
    const price = d.costTenths < 0 ? `with a ${formatDollars(-d.costTenths)} refund` : `for ${formatDollars(d.costTenths)}`;
    return `${verb} ${d.where} (${details}) ${price}${ratingNote}.`;
  },

  nothingToTerraform: (where: string) => `Nothing to terraform in ${where}.`,
  terraformFailed: (operation: string, where: string, why: string | undefined) =>
    `Terraform ${operation} in ${where} failed: ${why ?? "rejected"}.`,
  terraformed: (
    description: string,
    ops: number,
    costTenths: number,
    unlocked?: { clearTiles: number; flatTiles: number },
  ) => {
    let unlockNote = "";
    if (unlocked) {
      if (unlocked.clearTiles > 0 && unlocked.flatTiles > 0 && unlocked.flatTiles !== unlocked.clearTiles) {
        unlockNote = ` (+${unlocked.clearTiles} buildable, +${unlocked.flatTiles} flat tile(s))`;
      } else if (unlocked.clearTiles > 0) {
        unlockNote = ` (+${unlocked.clearTiles} buildable tile(s))`;
      } else if (unlocked.flatTiles > 0) {
        unlockNote = ` (+${unlocked.flatTiles} flat buildable tile(s))`;
      }
    }
    return `${description} (${ops} op(s), ${formatDollars(costTenths)})${unlockNote}.`;
  },
};

export const cleanupMessages = {
  reuseWithCleanLitter: () => "Use clean_litter to reuse a handyman.",
  noSweeper: () => "No sweeping handyman matches this request.",
  paused: () => "Resume the game before cleaning. Sweeping needs game time.",
  noLitter: () => "No accessible litter in this area. No staff changes.",
  hireUnidentified: () => "Hired a handyman but could not identify them. Inspect staff before retrying.",
  noLitterInPatrols: () => "No eligible litter within the selected patrols.",
  workerUnavailable: () => "Worker unavailable.",
  gamePaused: () => "Game paused.",
  dropsBlocked: () => "Some drops were blocked.",
  interrupted: (why: string) => `Cleanup interrupted. ${why}`,
  returned: (ok: boolean | undefined) => (ok ? " Returned to connected paths." : " Check worker location. Return drop blocked."),
  returnInterrupted: (why: string) => ` Return interrupted. Check worker location. ${why}`,
  /** The summary of one cleaning job; `cleared` is the composition of what went, when anything did. */
  finished: (f: { hired: boolean; staffId: number; drops: number; gone: number; sweeps: number; cleared?: string; note: string }) =>
    [
      `${f.hired ? "Hired roaming handyman #" : "Handyman #"}${f.staffId}.`,
      `${f.drops} drops, ${f.gone} targeted items gone, ${f.sweeps} sweeps recorded.`,
      f.cleared ? `Cleared targets: ${f.cleared}.` : "",
      f.note,
    ].filter(Boolean).join(" "),
  hotspotAssist: (staffId: number, zoneId: number) => `Roaming handyman #${staffId} dropped at old litter in zone #${zoneId}.`,
};

export const landMessages = {
  /** What a build search has to work with, as one comma-separated line. The counts are tiles. */
  advice: (a: { startAtGate?: unknown; dry: number; hills?: number; water?: number; rights?: number; forSaleBeyond?: unknown; heightCap?: unknown; noGrading?: unknown }) =>
    [
      a.startAtGate && "start with path_expansion from the park entrance",
      `${a.dry} clear flat tiles near paths for compact builds`,
      a.hills && `${a.hills} sloping tiles (try prefer_tunnels)`,
      a.water && `${a.water} water tiles (bridge or tunnel under the bed)`,
      a.rights && `${a.rights} rights tiles (cross above or below ground)`,
      a.forSaleBeyond && "land for sale beyond the boundary (extend rights first)",
      a.heightCap && "local height cap applies",
      a.noGrading && "no grading",
    ].filter(Boolean).join(", "),
  quotesCancelled: () => "Land quotes cancelled.",
  parcel: (p: { id: number; kind: string; size: number; x: number; y: number; price: number; distance: number; water: number; relief: number }) =>
    `#${p.id} ${p.kind} ${p.size}×${p.size} at (${p.x},${p.y}) ${formatDollars(p.price)}, ${p.distance} tiles from path, ${p.water} wet, relief ${p.relief}`,
  howToBuy: () => "manage_land buy with quote and max_cost_dollars, or cancel. Rights exclude ground-level building.",
  nothingForSale: () => "No adjoining parcel for sale.",
  badQuote: () => "Missing, expired or over-budget land quote. Survey again or check the cap.",
  parcelChanged: () => "Parcel changed. Survey again.",
  termsChanged: () => "Price, funds or permission changed. Survey again.",
  unverified: () => "Could not verify the entire purchase. Check ownership before buying again.",
  acquired: (tiles: number, kind: string, costTenths: number) =>
    `Acquired ${tiles} ${kind} tiles for ${formatDollars(costTenths)}. Start a fresh build search.`,
};

const hut = (present: unknown, ok: boolean, broken: string) => (!present ? "absent" : ok ? "connected" : broken);

export const serviceMessages = {
  loads: ["quarter", "half", "three quarters", "full", "any"],
  needsClosure: () => "Use update_ride to close it first and wait until empty. Reopen separately after servicing.",
  quoted: (job: string, costTenths: number, queue: boolean) =>
    `${job} quoted at ${formatDollars(costTenths)}. No change. ${queue ? "Close the ride first. " : ""}Repeat with max_cost_dollars to proceed.`,
  tooExpensive: (job: string, costTenths: number) => `${job} needs ${formatDollars(costTenths)}. Check cash and spending cap.`,
  noStation: () => "No such station. Inspect this ride for station numbers.",
  closeToExtend: () => "Close the ride to extend its queue. No need to wait for riders to exit. Reopen after construction.",
  noRoute: () => "No safe addition found. Check station access, existing queues and one-way signs.",
  accessJob: (job: string, rideId: number, tiles: number, clearing?: string) =>
    `${job} at #${rideId} (${tiles}${tiles === 1 ? " tile)" : " tiles)"}${clearing ? ` plus ${clearing}` : ""}`,
  plantsFixed: () => "Vegetation cannot be removed.",
  clearingQuoted: (label: string) =>
    `${label}. No change. Path price checked after clearing. Repeat with max_cost_dollars to allow clearing even if the path fails.`,
  plantsOverCap: () => "Plant cost exceeds spending cap.",
  afterClearing: (message: string) => `Vegetation cleared. ${message}`,
  siteChanged: () => "Site changed. Request a new route.",
  connected: (label: string, queueTiles: number) =>
    `${label} connected. Queue ${queueTiles} tiles. Check operations for other rides served.`,
  notConnected: (label: string, removed: number, added: number) =>
    `${label} did not connect. Removed ${removed}/${added} additions. Recheck access.`,
  notARide: () => "Select a ride, excluding shops and facilities.",
  golfControls: () => "Mini golf has no train, dispatch or inspection interval controls.",
  golfInspect: () => "Mini golf has no train, dispatch or inspection interval controls. Inspect station access instead.",
  at: (x: number, y: number, contents: string) => ` at (${x},${y}, ${contents})`,
  rideLine: (r: { id: number; name: string; status: string; brokenDown?: boolean; crashed?: boolean }) =>
    `#${r.id} ${r.name} ${r.status}${r.brokenDown ? " broken" : ""}${r.crashed ? " crashed" : ""}`,
  condition: (reliability: number, downtime: number, inspectionMinutes: number | undefined) =>
    `${reliability}% reliable, ${downtime}% downtime, inspections ${inspectionMinutes ? inspectionMinutes + " min" : "off"}`,
  operation: (o: { trains?: number; cars?: number; empty?: boolean; load?: string; minWait?: number; maxWait?: number }) =>
    `${o.trains ? `${o.trains} trains × ${o.cars ?? "?"} cars` : "No active trains"}${o.empty ? ", empty" : ", occupied"}` +
    `, load ${o.load ?? "off"}, min wait ${o.minWait === undefined ? "off" : o.minWait + "s"}, max wait ${o.maxWait === undefined ? "off" : o.maxWait + "s"}`,
  /** `entranceAt` and `exitAt` say where the broken link is, and are empty unless that side is unreachable. */
  station: (s: { index: number; hasEntrance?: boolean; entranceOK: boolean; entranceAt: string; hasExit?: boolean; exitOK: boolean; exitAt: string; queueTiles: number; queueMinutes: number }) =>
    `Station ${s.index} entrance ${hut(s.hasEntrance, s.entranceOK, "unreachable" + s.entranceAt)}, exit ${hut(s.hasExit, s.exitOK, "no route to gate" + s.exitAt)}, queue ${s.queueTiles} tiles, ${s.queueMinutes} min`,
  inspectionChoices: () => "Choose inspection minutes from 10, 20, 30, 45, 60 or 120.",
  inspectionUnchanged: () => "Inspection interval already set.",
  fixBeforeRefurbish: () => "Resolve the breakdown or crash before refurbishment.",
  refurbishment: (rideId: number) => `Refurbishment of #${rideId}`,
  needsTrack: () => "Train and dispatch controls require a tracked ride.",
  fixBeforeVehicles: () => "Resolve ride failures before changing vehicles.",
  carsRange: (min: number, max: number) => `Cars per train must be ${min}–${max}.`,
  dispatchUnchanged: () => "Dispatch already set.",
  nothingRequested: () => "Specify the requested ride setting.",
  partlyApplied: (applied: number, total: number, why: string) => `${applied}/${total} changes applied. ${why}`,
  stateUnavailable: () => "Ride state unavailable after service.",
  settingsLost: () => "The ride did not retain all settings. Inspect it before retrying.",
  trainsRequested: () => "Requested train configuration. Test or reopen and inspect actual counts. Station limits can reduce them.",
  refurbished: (rideId: number, costTenths: number) => `Refurbished #${rideId} for ${formatDollars(costTenths)}. Still closed.`,
  updated: (action: string, rideId: number) => `Updated ${action} on #${rideId}.`,
};

const link = (present: unknown, ok: boolean) => (!present ? "absent" : ok ? "connected" : "unreachable");

export const pathMessages = {
  // Removing a closed section for good.
  areaChanged: () => "Changed, furnished or protected area. Keep the signs or reopen.",
  pathRemains: () => "Unexpected path remains.",
  removed: (tiles: number) => `Permanently removed ${tiles} path tiles.`,
  removalStopped: (removed: number, total: number, why: string) =>
    `Stopped after ${removed}/${total} permanent removals. Signs retained. ${why}`,
  removalSigns: (message: string, left: readonly unknown[], before: number, after: number) =>
    `${message}${left.length ? ` Check remaining signs ${left.join(", ")}.` : " Removed closure signs."} Guest paths ${before} to ${after}. Recheck staff coverage.`,
  // Opening a fence between two paths.
  reserved: () => "Reserved build site.",
  unexpectedCharge: () => "Unexpected charge. Check access again.",
  unexpectedEdges: () => "Fence removed. Check unexpected path edges.",
  deadEndsJoined: () => "Connected two dead ends. No new tiles or junctions. Inspect paths and retention.",
  stationChanged: () => "Fence removed but station changed. Inspect operations.",
  fenceOpened: (f: { rideId: number; hasEntrance: unknown; entranceOK: boolean; hasExit: unknown; exitOK: boolean }) =>
    `Opened mesh fence for #${f.rideId}. Entrance ${link(f.hasEntrance, f.entranceOK)}, exit ${link(f.hasExit, f.exitOK)}. No new path tiles.`,
  recheckFence: (why: string) => `Fence removed. Recheck the connection. ${why}`,
  // Closing and reopening paths with no-entry signs.
  signUnverified: () => "Sign toggle unverified.",
  signChanged: () => "Sign changed.",
  bannerUnverified: () => "Cannot verify new banner.",
  detourChangedMidway: () => "Detour changed during placement.",
  accessDiffers: () => "Guest access differs from preview.",
  closureWorsened: (id: string | number) =>
    `Navigation complaints increased since closure ${id}. Inspect paths and consider reopening.`,
  noMissingLink: () => "No matching missing connection. Inspect paths.",
  notRemovable: () => "Use a current bare closure after at least one game week. Inspect paths.",
  reopenInstead: () => "Navigation worsened. Reopen this closure instead.",
  unknownClosure: () => "Inspect paths for a current closure or owned sign ID.",
  detourUnavailable: () => "Detour changed or unavailable. Inspect paths again.",
  noBanners: () => "No researched path banners available.",
  signOnReservedSite: () => "A proposed sign overlaps a reserved build site.",
  signsTooExpensive: () => "Insufficient cash for all signs.",
  closed: (bannerIds: readonly unknown[], id: string | number) =>
    `Placed no-entry signs ${bannerIds.join(", ")}. Reopen together with id ${id}`,
  reopened: (id: string | number) => `Reopened ${id}`,
  signsDone: (summary: string, before: number, after: number) =>
    `${summary}. Guest paths ${before} to ${after}. Use rebalance_cleaners to update patrols.`,
  reopenFailed: (why: string) => `${why} Inspect paths for remaining signs.`,
  closeFailed: (why: string, left: readonly unknown[]) =>
    `${why}${left.length ? ` Check remaining banners ${left.join(", ")}` : ""}`,
};

export const diversionMessages = {
  disconnected: (tiles: number) => `${tiles} regular path tiles disconnected.`,
  noRoute: (problem: string) => `${problem} No safe automatic route. Inspect paths.`,
  routeBlocked: (problem: string) => `${problem} Replacement route blocked. Inspect paths.`,
  repairOffer: (problem: string, tiles: number, costTenths: number, id: string) =>
    `${problem} Restore ${tiles}${tiles === 1 ? " tile (~" : " tiles (~"}${formatDollars(costTenths)}) with manage_paths(action="reconnect", id="${id}").`,
  detourVerified: () => " Detour access verified.",
  servesStation: () => "Path serves a shop or station.",
  returnLost: () => "Guest return route lost.",
  stationLost: (rideId: number) => `Station access lost at ride #${rideId}.`,
  reserved: () => "Replacement path reserved by another builder.",
  costIncreased: () => "Repair cost increased. Review the revised quote.",
  needCash: (costTenths: number) => `Need ${formatDollars(costTenths)} for detour.`,
  partlyLaid: (placed: number, total: number, why: string) => `Placed ${placed}/${total} detour tiles. ${why}`,
  repairExpired: () => "Expired path repair. Inspect paths.",
  parkChanged: () => "Park changed. Inspect paths.",
  built: (costTenths: number) => `Built detour for ${formatDollars(costTenths)}. `,
  /** `patrols` is the patrol follow-up, which already starts with a space when it says anything. */
  verified: (patrols: string) => `Access verified.${patrols}`,
  changed: () => "Path diversion changed. Choose a fresh site.",
  pathChanged: () => "Path changed or protected.",
  replacementMissing: () => "Replacement path missing.",
  cutsStopped: (removed: number, total: number, why: string, outcome: string) =>
    `Stopped after ${removed}/${total} cuts. ${why} Completed paths retained. ${outcome}`,
  retained: (patrols: string) => `Detour retained, access verified.${patrols}`,
  buildFailed: (why: string, outcome: string) => `${why} ${outcome}`,
  afterBuild: (built: boolean, itemName: string, issue: string) => `${built ? `Built ${itemName}. ` : "Build failed. "}${issue}`,
};

export const patrolMessages = {
  assigning: (staffId: number) => `Assigning manual patrol #${staffId}`,
  warning: (warnings: readonly string[]) => ` Patrol warning. ${warnings.join(" ")}`,
  updating: () => "Updating patrols",
  rectangles: (staffId: number, done: number, total: number) => `Patrol #${staffId}, ${done}/${total} rectangles complete.`,
  handymen: (done: number, total: number, staffId: number) => `Handyman patrols ${done}/${total} processed, now #${staffId}.`,
  mechanic: (staffId: number) => `Mechanic patrol #${staffId}`,
  mismatch: (staffId: number) => `Game patrol differs from requested tiles for #${staffId}`,
  noDropSite: (staffId: number) => `No drop site for handyman #${staffId}`,
  disappeared: (staffId: number) => `Handyman #${staffId} disappeared during placement.`,
  outside: (staffId: number) => `Handyman #${staffId} is outside patrol after placement.`,
  incomplete: (why: string) => ` Patrol update incomplete. ${why} Rebalance again to finish.`,
  nothingLeft: (staffId: number) => `No separate paths left for #${staffId} (roaming).`,
  failed: (staffId: number, why: string) => `#${staffId} ${why}`,
  uncovered: (tiles: number) => `${tiles} path tiles have no assigned handyman.`,
};

export const workMessages = {
  stopHint: () => " Use stop_work to interrupt.",
  nothingRunning: () => "No interruptible maintenance job is running.",
  stopping: () => "Stopping after the current gesture or group. Completed edits stay in place.",
  stoppedAt: (status: string) => `Stopped at ${status} Completed edits retained.`,
  speedRejected: () => "Speed rejected",
  speedNotRestored: () => "Could not restore simulation speed. Check the clock.",
  areaMaintenance: () => "Area maintenance",
  areaProgress: (done: number, total: number) => `Area maintenance, ${done}/${total} edits processed.`,
};

export const plantMessages = {
  clearing: (removals: number, costTenths: number) => `${removals} vegetation removals, ${formatDollars(costTenths)}`,
  changed: () => "Plant clearance changed or no longer affordable. Scan again.",
  stillObstructed: (done: number, total: number) => `Cleared ${done}/${total} plant edits. Site still obstructed. Scan again.`,
};

const HEADINGS = ["W", "S", "E", "N", "SW", "SE", "NE", "NW"];

export const rideDraftMessages = {
  siteGone: () => "Draft site is no longer available.",
  startFailed: () => "Failed to start ride.",
  started: () => "Placed the starting pieces. Choose the next move.",
  blockedTile: () => "Blocked tile.",
  mazePosition: (x: number | undefined, y: number | undefined) =>
    `Half-tile (${x},${y}). Finish on an east wall at odd X. @ moves, - fills.`,
  towerPosition: (sections: number) => `${sections} vertical sections`,
  /** `x` and `y` are tiles from the first piece, `z` is in the game's height units and `direction` is the engine's 0-7. */
  trackPosition: (x: number, y: number, z: number, direction: number) =>
    `From start (${x},${y}), height change ${z}, heading ${HEADINGS[direction]}`,
  noResult: () => "No result from game.",
  closed: () => "Draft closed.",
  staleStep: () => "Stale step_id.",
  atStart: () => "Already at the starting piece.",
  unknownPiece: () => "Unknown piece.",
  undone: () => "Undid the last piece.",
  placed: (move: string) => `Placed ${move}.`,
  noRoomToFinish: () => "No room for this return or station paths. Undo or extend the draft.",
  cannotFinish: () => "Could not finish here. Undo or extend the draft.",
  opened: (name: string, rideId: number) => `Opened ${name} #${rideId}.`,
  scrapped: (name: string) => `Scrapped ${name} draft.`,
};

export const mechanicMessages = {
  roams: (staffId: number) => `Mechanic #${staffId} now roams.`,
  /** `patrols` is the patrol follow-up, which already starts with a space when it says anything. */
  autoRestored: (patrols: string) => `Restored automatic mechanic patrol.${patrols}`,
  noBreakdown: () => "No confirmed breakdown for this ride.",
  chooseFor: (rideId: number, hint: string) => `Ride #${rideId}: ${hint}.`,
  notEligible: (hint: string) => `Select a placed mechanic with repair orders. ${hint}.`,
  placed: (staffId: number, rideName: string) => `Placed mechanic #${staffId} by ${rideName} exit. Check rides for repair progress.`,
  placementFailed: () => "Exit path found, but mechanic placement failed. Check staff and retry.",
  exitOutsidePatrol: () => "Exit outside patrol. Select a covering mechanic or use clear_patrol.",
  noExitPath: () => "No connected exit path. Inspect station access with service_ride.",
};

export const handymanMessages = {
  rebalanceTakesNoTarget: () => "Rebalance takes no staff_id or zone_id.",
  noneAutomatic: () => "No automatic handymen. Use auto_patrol with staff_id first.",
  zoneUnreachable: () => "Zone has no reachable park paths.",
  previewNeedsBoth: () => "Choose a handyman and zone.",
  previewChange: (staffId: number, from: number, to: number) => `#${staffId} from ${from} to ${to} tiles`,
  preview: (p: { staffId: number; tiles: number; covered: number; total: number; overlap: number; changes: readonly string[] }) =>
    `Preview only. Pin #${p.staffId} to ${p.tiles} tiles. ${p.covered}/${p.total} covered${p.overlap ? `, ${p.overlap} shared` : ""}. ${p.changes.join(", ")}`,
  chooseHandyman: () => "Choose a handyman by staff_id.",
  zoneRule: () => "Assign and expand require a zone. Clear and auto take no zone.",
  patrolsApart: () => "No walking route connects these patrols.",
  nowAutomatic: (staffId: number, summary: string, warning: string) => `Handyman #${staffId} patrol auto. ${summary}${warning}`,
  patrolSet: (staffId: number, mode: string, tiles: number, warning: string) =>
    `Handyman #${staffId} patrol ${mode}${tiles ? ` (${tiles} tiles)` : ""}.${warning}`,
  patrolIncomplete: (why: string) => `Patrol change incomplete. ${why}`,
  needsPath: () => "Build an accessible path before hiring a handyman.",
  hiredSeveral: (hired: number) => `Hired ${hired} handymen.`,
  hiredSome: (hired: number, wanted: number, why: string) => `Hired ${hired} of ${wanted} handymen. Stopped: ${why}.`,
  patrolsUpdated: () => " Automatic patrols updated.",
  hireUnidentified: () => "Could not identify new hire.",
};
