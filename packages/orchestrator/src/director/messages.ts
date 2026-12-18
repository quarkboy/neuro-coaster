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
 * Not everything is here yet. The modules for paths, land, ride service,
 * cleanup, plants and ride drafts word their results inline.
 *
 * `why` is always the game's own explanation, already made readable by
 * `describeEngineError`.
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
  nothingToChange: () => "No financial changes provided.",
  updated: () => "Updated park finances/campaigns.",
  updateFailed: (why: string) => `Finance update failed: ${why}`,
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
};

/** One line per site in a placement menu, and one per item in a build catalog. */
export const siteMessages = {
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
