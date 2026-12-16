import { MAX_HANDYMAN_HIRES } from "./engine.ts";
import { clockLabel } from "./clock.ts";
import { briefAlerts, briefState, changes, designatedCount, qualifiedCount, type BriefState } from "./brief.ts";
import { LITTER_WARNING, composition, litterBrief, workload } from "./sanitation.ts";
import { observePaths, worsened } from "./live/paths.ts";
import { ruleBrief, ledger, challenge, pace, coasterGoal, monthlyNet } from "./scenario.ts";
import { attendanceBrief, attendanceReport, retentionReport, guestNeeds, marketingSummary } from "./attendance.ts";
import { coversExit } from "../solver/ride-operations.ts";
import { formatDollars } from "./currency.ts";
export { formatDollars } from "./currency.ts";
import { presentDraft } from "../coaster/guidance.ts";
import {
  RideType, HEAT_CELL_TILES,
  THOUGHT_ITEM_NONE,
  worldToTile,
  type InventedRideInfo,
  type ParkDate,
  type ParkSnapshot,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { BuildCategory, InspectTopic } from "./schemas.ts";

const MONTHS = ["Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"];

export const BUILD_CATALOG_PAGE_SIZE = 12;
export const INSPECT_LIST_PAGE_SIZE = 15;
export const INSPECT_ZONES_PAGE_SIZE = 8;

interface PageSlice<T> {
  slice: readonly T[];
  page: number;
  totalPages: number;
  start: number;
  end: number;
}

function paginate<T>(items: readonly T[], requestedPage: number, pageSize: number): PageSlice<T> {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, Math.trunc(requestedPage) || 1));
  const offset = (page - 1) * pageSize;
  const slice = items.slice(offset, offset + pageSize);
  return {
    slice,
    page,
    totalPages,
    start: items.length === 0 ? 0 : offset + 1,
    end: offset + slice.length,
  };
}

function pageFooter(command: string, page: number, totalPages: number, start: number, end: number, total: number): string {
  const next = page < totalPages ? ` Call ${command} for more.` : "";
  return `Page ${page}/${totalPages} (showing ${start}-${end} of ${total}).${next}`;
}

export function formatDate(date: ParkDate): string {
  const m = MONTHS[date.month] ?? `M${date.month + 1}`;
  return `${m} ${date.day}, Yr ${date.year}`;
}

// ScenarioObjective.cpp in the pinned OpenRCT2 build. The scripting API
// exposes the guest target but omits these two fixed rating requirements.
export function requiredRating(type: string): number | undefined {
  if (type === "guestsBy") return 600;
  if (type === "guestsAndRating") return 700;
  return undefined;
}

function progress(label: string, current: number, target: number): string {
  const gap = target - current;
  return `${label} ${current}/${target} (${gap > 0 ? gap + " short" : gap < 0 ? -gap + " above" : "at target"})`;
}

export function objectiveProgress(s: ParkSnapshot): string {
  const o = s.scenario;
  const deadline = `by end of October, Year ${o.objectiveYear}`;
  const value = () => `park value ${formatDollars(s.parkValue)} of ${formatDollars(o.objectiveParkValue)}`;
  switch (o.objectiveType) {
    case "guestsBy":
    case "guestsAndRating": {
      const targets = [progress("guests", s.guests, o.objectiveGuests),
        progress("rating", s.rating, requiredRating(o.objectiveType)!)].join(", ");
      return o.objectiveType === "guestsBy" ? `${targets} ${deadline}` :
        `${targets}. The park risks closure after four weeks below 700.`;
    }
    case "parkValueBy": return `${value()} ${deadline}`;
    case "repayLoanAndParkValue": return `repay remaining ${formatDollars(s.bankLoan)} and reach ${value()}`;
    case "monthlyRideIncome":
    case "monthlyFoodIncome": {
      const goal = o.objectiveType === "monthlyRideIncome" ? "ride income" : "shop and food profit after stock costs";
      const month = s.ledger?.[0];
      const current = month ? formatDollars(o.objectiveType === "monthlyRideIncome" ? month.tickets : monthlyNet(month)) + " so far" : "";
      return `monthly ${goal}` + (current ? " " + current : "") + (o.objectiveMonthlyIncome === undefined ? "" : ` of at least ${formatDollars(o.objectiveMonthlyIncome)}`);
    }
    case "10Rollercoasters": return "Open 10 different coaster types with excitement of at least 6.00 each.";
    case "10RollercoastersLength":
      return "Open 10 different coaster types with excitement of at least 7.00 each" +
        (o.objectiveLength === undefined ? "." : ` and length of at least ${o.objectiveLength} m each.`);
    case "finish5Rollercoasters":
      return "Finish the five designated coasters" + (o.objectiveExcitement === undefined ? "." :
        ` with excitement of at least ${(o.objectiveExcitement / 100).toFixed(2)} each.`);
    case "haveFun": return "Have fun growing your park.";
    case "none": return "No scenario target.";
    default: return o.objectiveType;
  }
}

// Other thought items can be shop products sharing the same numeric IDs.
const rideThoughts = new Set([
  "cant_afford_ride", "more_thrilling", "intense", "sickening", "bad_value", "good_value",
  "was_great", "queuing_ages", "cant_find", "not_paying", "not_while_raining", "get_off", "get_out", "not_safe",
]);

export function ratingAdvice(world: DirectorWorldView): string {
  const thoughts = world.guests.topThoughts.slice(0, 3).map(t => `${t.type} (${t.count})`).join(", ");
  return [world.guests.litter?.length ? litterBrief(world) : "", thoughts ? `Top thoughts include ${thoughts}.` : ""]
    .filter(Boolean).join(" ");
}

export function formatParkBrief(world: DirectorWorldView, previous?: BriefState, now = briefState(world)): string {
  const { snapshot, rides, guests } = world;
  const reset = previous?.park !== undefined && (previous.park !== now.park ||
    (previous.tick !== undefined && now.tick !== undefined && previous.tick > now.tick));
  const prior = reset ? undefined : previous;
  const lines = [
    `Park: ${snapshot.parkName} (${snapshot.parkOpen ? "OPEN" : "CLOSED"}) | ${formatDate(snapshot.date)} | ${clockLabel(snapshot)}`,
    ...(snapshot.rules ? [ruleBrief(snapshot)] : []),
    ...(snapshot.attendance?.noMoney ? [] : [`Cash: ${formatDollars(snapshot.cash)} (Loan: ${formatDollars(snapshot.bankLoan)}/${formatDollars(snapshot.maxBankLoan)})`]),
    `Rating: ${snapshot.rating}/999 | Guests: ${snapshot.guests}`,
    `Rides/Stalls: ${rides.length} | Weather: ${snapshot.weather.current} (${snapshot.weather.temperature}C)`,
    `Objective: ${snapshot.scenario.objectiveType} (status=${snapshot.scenario.status}) — ${now.qualified === undefined ? "" : now.qualified + "/" + now.target + " qualifying entries. "}${objectiveProgress(snapshot)}`,
  ];
  if (prior) lines.push(changes(now, prior));
  if (world.pathWarning) lines.push(world.pathWarning);
  if (world.constructionRideId !== undefined) lines.push(constructionNote(world.constructionRideId));
  if (world.operations?.length) lines.push(world.operations.length+" flagged rides or businesses. Inspect operations. "+world.operations[0]);
  const flow = attendanceBrief(snapshot);
  if (flow) lines.push(flow);
  if (guests.litter?.length) lines.push(litterBrief(world));

  const alerts = briefAlerts(world, prior);
  if (alerts) lines.push("Alerts: " + alerts);
  else if (guests.topThoughts.length > 0) {
    lines.push(
      `Top guest thoughts: ${guests.topThoughts
        .slice(0, 3)
        .map((t) => `${t.type} (x${t.count})`)
        .join(", ")}`,
    );
  }
  if (previous) return lines.join("\n");
  if (world.availableSceneryStyles && world.availableSceneryStyles.length > 0) {
    lines.push(`Scenery styles: ${world.availableSceneryStyles.join(", ")}`);
  }
  lines.push(
    "Controls: start_build(category[, item_number]) builds gentle_ride, thrill_ride, shop_stall, facilities, custom_ride (non-coaster tracks, towers and mazes; design=draft starts live editing, design=? lists pieces), prebuilt_coaster, custom_coaster, transport_ride, or path_expansion; choose_site/finish_coaster accept color_theme.",
    "With custom_coaster, pick a station and shape the track around rides or over water. The builder suggests sections, simulates runs, offers fixes and can try to close the circuit.",
    "Park ops: " + [
      !snapshot.parkOpen && "open_park when ready",
      "manage_land (survey before buying)",
      snapshot.attendance?.noMoney
        ? `manage_staff (no wages, hire_handyman count 1–${MAX_HANDYMAN_HIRES} per call without zone_id)`
        : "manage_staff (optional zone_id or hire_handyman with count for a crew)",
      "manage_paths", "stop_work",
      snapshot.attendance?.noMoney ? "manage_finances (research only)" :
        snapshot.rules?.ridePrices !== false && !snapshot.attendance?.marketingForbidden
          ? "manage_finances (incl. ride_voucher)" : "manage_finances (inspect finances for rules)",
      "update_ride", "service_ride", "demolish_ride", "furnish_area", "decorate_area",
      !["forbidTreeRemoval", "forbidLandscapeChanges"].every(flag => snapshot.rules?.restrictions.includes(flag)) && "terraform_zone",
      "focus_camera", "inspect_park", "set_game_speed",
    ].filter(Boolean).join(", ") + ".",
  );
  return lines.join("\n");
}

function testWarnings(world: DirectorWorldView) {
  return (world.overdueTests ?? []).map(id =>
    `#${id} unrated for at least a game month. Inspect with service_ride for dispatch, access or a stalled train before building a replacement.`);
}

type InspectCatalog = { paths?: Awaited<ReturnType<typeof import("./live/paths.ts").listPaths>>; rows?: string[]; style?: string; search?: string };

export function formatInspectReport(topic: InspectTopic, world: DirectorWorldView, requestedPage = 1,
  catalog: InspectCatalog = {}): string {
  const { snapshot, rides, research, analysis } = world;

  switch (topic) {
    case "attendance": return attendanceReport(snapshot);
    case "retention": return retentionReport(world, requestedPage);
    case "paths": return pathsReport(world, requestedPage, catalog);
    case "scenery": return sceneryReport(requestedPage, catalog);
    case "finances":
      return [
        `Finances for ${snapshot.parkName}:`,
        ...(snapshot.attendance?.noMoney ? ["No-money park."] : [
        `- Cash: ${formatDollars(snapshot.cash)}`,
        `- Bank loan: ${formatDollars(snapshot.bankLoan)} / max ${formatDollars(snapshot.maxBankLoan)}`,
        `- Park value: ${formatDollars(snapshot.parkValue)} | Company value: ${formatDollars(snapshot.companyValue)}`,
        `- Park entry fee: ${formatDollars(snapshot.entranceFee)}`,
        ...ledger(snapshot),
        ...(snapshot.attendance ? [marketingSummary(snapshot.attendance)] : []),
        ]),
        ruleBrief(snapshot),
      ].join("\n");

    case "guests": return guestsReport(world);

    case "operations": return operationsReport(world, requestedPage);
    case "rides": return ridesReport(world, requestedPage);

    case "staff": return staffReport(world, requestedPage);

    case "research": return researchReport(world, requestedPage);

    case "scenario": {
      const designated = designatedCount(world);
      return [
        `Scenario: ${snapshot.scenario.name} (${snapshot.scenario.filename})`,
        `Status: ${snapshot.scenario.status} | Objective: ${snapshot.scenario.objectiveType}`,
        `${formatDate(snapshot.date)} | ${clockLabel(snapshot)} | Guests: ${snapshot.guests} | Rating: ${snapshot.rating}/999`,
        `Targets: ${objectiveProgress(snapshot)}`,
        ...(designated === undefined ? [] : [designated + "/5 designated coasters qualify."]),
        ...[ruleBrief(snapshot), pace(snapshot)].filter(Boolean),
        ...challenge(snapshot, rides.filter(r => r.id !== world.constructionRideId), research),
        ...testWarnings(world),
        ...(snapshot.scenario.objectiveType.startsWith("monthly") ? ledger(snapshot) : []),
        ...(snapshot.scenario.status === "inProgress" && snapshot.rating < (requiredRating(snapshot.scenario.objectiveType) ?? 0)
          ? [ratingAdvice(world)] : []),
      ].join("\n");

    }
    case "zones":
      return formatZonesReport(analysis.zones, world.availableSceneryStyles, requestedPage);
  }
}

function formatZonesReport(
  zones: ZoneSummary[],
  availableSceneryStyles?: readonly string[],
  requestedPage = 1,
): string {
  const p = paginate(zones, requestedPage, INSPECT_ZONES_PAGE_SIZE);
  const lines =
    zones.length === 0
      ? ["No owned zones available."]
      : [
          `Zones (${zones.length}):`,
          ...p.slice.map(
            (z) =>
              `#${z.id} ${z.name} at (${z.centerX},${z.centerY}) — buildable=${z.buildableTiles} tiles${!z.drainableTiles ? "" : ", drainable=" + z.drainableTiles}, traffic index=${z.trafficScore}${z.rideIds.length ? ", rides=[" + z.rideIds.join(",") + "]" : ""}`,
          ),
        ];
  if (p.page === 1 && availableSceneryStyles?.length) {
    lines.push(`Available scenery styles: ${availableSceneryStyles.join(", ")}`);
  }
  if (p.totalPages > 1) {
    lines.push(
      pageFooter(`inspect_park(topic="zones", page=${p.page + 1})`, p.page, p.totalPages, p.start, p.end, zones.length),
    );
  }
  return lines.join("\n");
}

export interface BuildMenuOption {
  number: number;
  label: string;
  rideItem?: InventedRideInfo;
  td6Name?: string;
  layoutName?: string;
  design?: string;
}

export function formatBuildCatalog(category: BuildCategory, options: BuildMenuOption[], requestedPage = 1): string {
  if (options.length === 0) {
    return `No unlocked or placeable options currently available in ${category}.`;
  }
  const p = paginate(options, requestedPage, BUILD_CATALOG_PAGE_SIZE);
  const lines = [
    `Available ${category} options (call start_build with category="${category}" and item_number):`,
    ...(p.page === 1 && category === "custom_ride" ? ['Add design="draft" for live editing, design="?" for pieces, or design="..." for your own layout. Omit for the preset.'] : []),
    ...(p.page === 1 && category === "custom_coaster" ?
      ["Stations can stand over water. Try a compact circuit, follow a shoreline, use prefer_tunnels on hillsides or sync_with_ride_id for dueling."] : []),
    ...p.slice.map((o) => `${o.number}. ${o.label}`),
  ];
  if (p.totalPages > 1) {
    lines.push(
      pageFooter(
        `start_build(category="${category}", page=${p.page + 1})`,
        p.page,
        p.totalPages,
        p.start,
        p.end,
        options.length,
      ),
    );
  }
  return lines.join("\n");
}

export interface SiteProposalView {
  choice: number;
  summary: string;
}

export function formatPlacementMenu(
  menuId: number,
  itemName: string,
  proposals: SiteProposalView[],
): string {
  return [
    `PLACEMENT_MODE (menu_id=${menuId}) for "${itemName}":`,
    ...proposals.map((p) => `${p.choice}. ${p.summary}`),
  ].join("\n");
}
export function formatCrisisPrompt(crisis: {
  eventId: number;
  summary: string;
  options: Array<{ choice: number; label: string }>;
}): string {
  return [
    `PARK EVENT (event_id=${crisis.eventId}): ${crisis.summary}`,
    ...crisis.options.map((o) => `${o.choice}. ${o.label}`),
  ].join("\n");
}

export function formatCoasterBuilderState(raw: CoasterBuilderView, mode: "engineering" | "assisted" = "engineering", world?: DirectorWorldView): string {
  const draft = presentDraft(raw, mode);
  const lines: string[] = [
    `COASTER_BUILDER (step_id=${draft.stepId}) for "${draft.rideName}" (${draft.rideTypeName}, ${
      draft.isShuttle ? (draft.isClosed ? "SHUTTLE COMPLETE" : "CHOOSE LAUNCH SPIKE") : draft.isClosed ? "CIRCUIT CLOSED" : `OPEN ENDED, ${draft.distanceToStationTiles} tiles to station`
    }):`,
  ];
  if (world?.snapshot.scenario.status === "inProgress") {
    const s = world.snapshot;
    const countdown = s.scenario.objectiveType === "guestsAndRating" && s.rules?.warningDays;
    const backlog = (world.sanitation?.persistent ?? 0) > LITTER_WARNING;
    if (countdown) lines.push(`Closure risk: rating ${s.rating}. ${pace(s)}`);
    if (backlog || (countdown && world.guests.litter?.length)) {
      lines.push(`${litterBrief(world)} Use manage_staff for cleanup without losing this step.`);
    }
  }
  const goal = world && coasterGoal(world.snapshot);
  if (goal && world) {
    const count = qualifiedCount(world);
    lines.push(`Goal: ${count}/10 distinct open entries. Need excitement ≥${(goal.min / 100).toFixed(2)}` +
      (goal.length ? ` and ≥${goal.length}m` : "") + ". Verify after testing.");
  }
  function shortfall(metres: number, excitement?: number) {
    if (!goal) return "";
    const gaps = [];
    if (goal.length && metres < goal.length) gaps.push(`${goal.length - metres}m short`);
    if (excitement === undefined) gaps.push("excitement unknown");
    else if (excitement < goal.min) gaps.push(`${((goal.min - excitement) / 100).toFixed(2)} below excitement target`);
    return gaps.length ? " · Estimate: " + gaps.join(", ") : "";
  }
  if ("sim" in draft) {
    lines.push(
      `Sections: ${draft.sectionCount} (${draft.pieceCount} pcs, ${draft.sim.rideLengthMeters}m${draft.sim.completedCircuit || (!draft.isClosed && draft.sim.reachedEnd) ? "" : " traveled, incomplete simulation"}) | Head: ${draft.headSpeedMph} mph, ${draft.headHeightFt >= 0 ? "+" : ""}${draft.headHeightFt}ft | Max speed: ${draft.sim.maxSpeedMph} mph`,
      `G-forces: +${draft.sim.maxPositiveG.toFixed(1)}G / ${draft.sim.minVerticalG.toFixed(1)}G vert, ${draft.sim.maxLateralG.toFixed(1)}G lat | Lift: ${draft.liftSpeedMph} mph | Trains: ${draft.numTrains}x${draft.numCarsPerTrain} | Mode: ${draft.mode}`,
    );

    if (draft.isClosed && draft.sim.completedCircuit) {
      const gap = shortfall(draft.sim.rideLengthMeters, draft.sim.ratings?.excitement);
      if (gap) lines.push(gap.slice(3) + ". Consider tuning or undoing before finishing.");
    }
    if (draft.sim.ratings) {
      const r = draft.sim.ratings;
      lines.push(
        `Simulated Ratings: Excitement=${(r.excitement / 100).toFixed(2)}, Intensity=${(r.intensity / 100).toFixed(2)}, Nausea=${(r.nausea / 100).toFixed(2)} | Drops: ${draft.sim.drops}, Inversions: ${draft.sim.inversions}`,
      );
    }
  } else {
    lines.push(
      `Assisted | Sections: ${draft.sectionCount} (${draft.pieceCount} pcs) | Height: ${draft.headHeightFt}ft`,
      `Lift setting: ${draft.liftSpeedMph} mph | Trains: ${draft.numTrains}x${draft.numCarsPerTrain} | Mode: ${draft.mode}`,
      "Inspect the ride after testing for measured ratings.",
    );
  }

  if (draft.diagnostics.length > 0) {
    lines.push("Diagnostics:");
    for (const d of draft.diagnostics) {
      lines.push(`- [${d.severity.toUpperCase()}] ${d.message}`);
    }
  }

  if (draft.fixes.length > 0) {
    lines.push(`Suggested Fixes (call apply_fix(step_id=${draft.stepId}, fix_id=<N>)):`);
    for (const f of draft.fixes) {
      lines.push(`  fix_id=${f.fixId}: ${f.summary}`);
    }
  }

  if (!draft.isClosed && draft.options.length > 0) {
    lines.push(`Next Elements (call add_element(step_id=${draft.stepId}, choice=1..${draft.options.length})):`);
    for (const o of draft.options) {
      const warn = o.warning ? ` [WARN: ${o.warning}]` : "";
      const projection = "projected" in o && o.projected;
      const estimate = projection ? ` · ~${projection.metres}m` + shortfall(projection.metres, projection.excitement) : "";
      lines.push(`${o.choice}. ${o.label}${o.preview ? " — " + o.preview : ""}${estimate}${warn}`);
    }
  } else if (draft.isClosed) {
    lines.push(
      `${draft.isShuttle ? "Shuttle complete!" : "Circuit is closed!"} Call finish_coaster(name, open_immediately=true/false), tune_coaster,${draft.fixes.length ? " apply_fix," : ""} or undo_elements.`,
    );
  } else {
    lines.push(`No forward elements available from here; call undo_elements or scrap_coaster.`);
  }

  return lines.join("\n");
}

function pathsReport(world: DirectorWorldView, requestedPage: number, catalog: InspectCatalog): string {
  const { guests } = world;
  const paths = catalog.paths;
  if (!paths) return "Path survey unavailable.";
  const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
  const options = paths.detours.map(d => ({d, near: observePaths(guests,d.cells).nearby}));
  options.sort((a,b) => b.near - a.near || b.d.count - a.d.count);
  // A large detour in a quiet corner may affect very few guests.
  // Use only the same rounded heat cells available in the guest report.
  const links = paths.links.map(link => {
    const near = guests.heatCells.reduce((sum, cell) => {
      const x = (cell.cellX + 0.5) * HEAT_CELL_TILES;
      const y = (cell.cellY + 0.5) * HEAT_CELL_TILES;
      return sum + (Math.hypot(x-link.fence.x,y-link.fence.y) <= 12 ? cell.navigation ?? 0 : 0);
    },0);
    return {link,near};
  }).sort((a,b) => b.near-a.near);
  const rows = [
    ...links.map(({link:l,near}) => "from" in l ?
      `Reconnect ${l.id} by removing one mesh fence at (${l.fence.x},${l.fence.y}), ${count(near,"nearby complaint")}. Two dead ends become a through path. Estimated walk to gate from farther end drops from ${l.from} to ${l.to} steps. No new tiles.` :
      `Reconnect ${l.id} for ride #${l.ride} station ${l.station}. Remove one mesh fence at (${l.fence.x},${l.fence.y}) and reconnect existing paths. No new tiles.`),
    ...paths.closures.map(c => {
      const now = observePaths(guests,c.cells);
      const advice = !c.weeks ? "Wait one game week before deciding." :
        worsened(c.before,now) ? "Navigation worsened. Consider reopening." :
        c.removable ? `Remove ${c.id} permanently (${c.removable} tiles) only if empty and no longer needed.` :
        "Keep signs or reopen. Protected or changed paths.";
      return `Reopen ${c.id} (${count(c.signs.length,"sign")}). Navigation complaints before → now: nearby ${c.before.nearby} → ${now.nearby}, park ${c.before.lost}/${c.before.total} → ${now.lost}/${now.total}. ${advice}`;
    }),
    ...options.map(({d,near}) => `Close ${d.id} (${d.kind}, ${count(near,"nearby complaint")}) to exclude ${d.count} tiles, ${count(d.junctions,"junction")}, ${count(d.deadEnds,"dead end")} with ${count(d.gates.length,"sign")} at ${d.gates.map(g=>g.x+","+g.y).join(" / ")}.`),
    ...paths.repairs,
    ...paths.signed.map(s => `Reopen sign ${s.bannerId} at (${s.x},${s.y}).`),
  ];
  const page = paginate(rows,requestedPage,8);
  return [`${paths.active} guest-accessible park path tiles${paths.physical > paths.active ? `, ${paths.physical-paths.active} behind signs` : ""}. Regular paths have ${paths.junctions} junctions and ${paths.deadEnds} dead ends. ${paths.core} protected route tiles.${links.length || options.length || paths.closures.length ? " Nearby counts cover overlapping map cells." : ""}${paths.physical > paths.active || options.length ? " Staff ignore signs." : ""}`,
    ...(rows.length ? page.slice : ["No eligible detours or owned closures found."]),
    ...(page.totalPages > 1 ? [`Page ${page.page} of ${page.totalPages}.`] : [])].join("\n");
}

function sceneryReport(requestedPage: number, catalog: InspectCatalog): string {
  const { rows, style, search } = catalog;
  const matches = (rows ?? []).filter(r => !search || r.toLowerCase().includes(search.toLowerCase()));
  if (!matches.length) return search || style ? "No unlocked scenery matches these filters." : "No unlocked scenery found.";
  const p = paginate(matches, requestedPage, 10);
  const next = "inspect_park " + JSON.stringify({topic: "scenery", style, search, page: p.page + 1});
  return [p.page === 1 ? "Unlocked scenery. Use the ID after the dash with decorate_area, style auto and object_id." : "Unlocked scenery (object_id after dash).",
    ...p.slice, ...(p.totalPages > 1 ? [pageFooter(next, p.page, p.totalPages, p.start, p.end, matches.length)] : [])].join("\n");
}

function guestsReport(world: DirectorWorldView): string {
  const { rides, guests } = world;
  const lines = [
    ...(guests.litter?.length ? [litterBrief(world)] : []),
    `Guests in park: ${guests.totalInPark}${guests.lostCount ? ", navigation complaints: " + guests.lostCount : ""}.`,
    ...guestNeeds(guests),
  ];
  for (const need of ["hungry", "thirsty", "navigation"] as const) {
    const hot = guests.heatCells.filter(c => c[need]).sort((a,b) => b[need]! - a[need]!).slice(0,3);
    const centre = (c: number) => c * HEAT_CELL_TILES + HEAT_CELL_TILES / 2;
    if (hot.length) lines.push(need + " clusters: " + hot.map(c =>
      c[need] + " near (" + centre(c.cellX) + "," + centre(c.cellY) + ")").join(", "));
  }
  if (guests.topThoughts.length > 0) {
    lines.push(
      "Top thoughts: " +
        guests.topThoughts
          .slice(0, 5)
          .map((t) => {
            const rideName =
              t.item !== THOUGHT_ITEM_NONE && rideThoughts.has(t.type) ? rides.find((r) => r.id === t.item)?.name : undefined;
            return rideName
              ? `${t.type} on "${rideName}" (${t.count})`
              : `${t.type} (${t.count})`;
          })
          .join(", "),
    );
  }
  if (guests.sampleGuests.length > 0) {
    lines.push(
      "Sample guests: " +
        guests.sampleGuests
          .map((g) => `#${g.id} "${g.name}"${g.isLost ? " [navigation complaint]" : ""}${g.topThought ? ` (${g.topThought})` : ""}`)
          .join("; "),
    );
  }
  return lines.join("\n");
}

function constructionNote(id: number): string {
  return `#${id} under construction. Wait for completion before checking access or opening.`;
}

function operationsReport(world: DirectorWorldView, requestedPage: number): string {
  const rows = [...testWarnings(world), ...(world.operations ?? [])];
  const pending = world.constructionRideId;
  if (!rows.length) return pending === undefined ? "No ride exceptions observed." : constructionNote(pending);
  const p = paginate(rows, requestedPage, 8);
  return ["Ride operations (" + rows.length + " flagged).",
    ...(pending === undefined ? [] : [constructionNote(pending)]),
    ...p.slice, ...(p.totalPages > 1 ? [pageFooter('inspect_park(topic="operations", page='+(p.page+1)+')',
      p.page,p.totalPages,p.start,p.end,rows.length)] : [])].join("\n");
}

function ridesReport(world: DirectorWorldView, requestedPage: number): string {
  const { rides, staff } = world;
  if (rides.length === 0) return "No rides or stalls built yet.";
  const p = paginate(rides, requestedPage, INSPECT_LIST_PAGE_SIZE);
  const lines = [
    `Rides & Stalls (${rides.length}):`,
    ...p.slice.map((r) => {
      if (r.id === world.constructionRideId) return `#${r.id} "${r.name}" [${r.classification}, under construction]`;
      const price =
        r.type === RideType.INFORMATION_KIOSK && r.price[0] !== undefined && r.price[1] !== undefined
          ? `${formatDollars(r.price[0])}/${formatDollars(r.price[1])}`
          : r.price[0] !== undefined
            ? formatDollars(r.price[0])
            : undefined;
      const customerLabel =
        r.classification === "stall"
          ? "sales"
          : r.classification === "facility"
            ? "visitors"
            : "riders";
      const ein =
        r.classification === "ride" && r.excitement >= 0
          ? ` | E=${(r.excitement / 100).toFixed(2)} I=${(r.intensity / 100).toFixed(2)} N=${(r.nausea / 100).toFixed(2)}`
          : "";
      const maintenance = r.brokenDown ? " BROKEN DOWN" + r.stations.map(({exit, stationIndex, hasEntrance}, i) => {
        const label = r.stations.length > 1 ? " station " + (stationIndex ?? i) : "";
        if (!exit) return label + (hasEntrance ? " (entrance only)" : " (no exit)");
        const x = worldToTile(exit.x), y = worldToTile(exit.y);
        const ids = staff.filter(s => coversExit(s, exit)).map(s => "#" + s.id);
        return `${label} exit (${x},${y}) covered by ${ids.join(",") || "none"}`;
      }).join("") : "";
      const money = world.snapshot.attendance?.noMoney ? "" :
        (price ? " price=" + price : "") + " profit=" + formatDollars(r.totalProfit);
      return `#${r.id} "${r.name}" [${r.classification}, ${r.status}]${maintenance}${money} ${customerLabel}=${r.totalCustomers}${ein}`;
    }),
  ];
  if (p.totalPages > 1) {
    lines.push(
      pageFooter(`inspect_park(topic="rides", page=${p.page + 1})`, p.page, p.totalPages, p.start, p.end, rides.length),
    );
  }
  return lines.join("\n");
}

function staffReport(world: DirectorWorldView, requestedPage: number): string {
  const { staff, analysis } = world;
  const coverage = world.cleaning;
  const report = world.sanitation;
  const p = paginate(staff, requestedPage, INSPECT_LIST_PAGE_SIZE);
  const lines = [
    `Staff (${staff.length}):`,
    ...(p.page === 1 && coverage?.total ? [
      `Handyman patrols cover ${coverage.covered}/${coverage.total} guest-accessible path tiles${coverage.overlap ? `, ${coverage.overlap} shared` : ""}.`,
      ...coverage.pressure.filter(z => z.missing > 0).map(z => `Zone #${z.id}: ${z.missing} uncovered.`),
    ] : []),
    ...(p.page === 1 ? [litterBrief(world), ...workload(world), world.litterAccess].filter(Boolean) : ["Park coverage and litter on page 1."]),
    ...(p.page === 1 && (report?.hotspots.length || report?.persistent) ? [
      ...(report.unassigned ? [`${report.unassigned} persistent item${report.unassigned === 1 ? "" : "s"} outside sweeping patrols.`] : []),
      ...(report.persistent && coverage?.overlap ? ["Shared items count for each patrol."] : []),
      ...report.hotspots.map(h => {
        const details = [h.recurring && "recurring", h.old && h.old + " persistent",
          h.gone && h.gone + " previous items gone",
          composition(h.count, h.vomit ?? 0)].filter(Boolean);
        return `Zone #${h.id} has ${h.count} items (${details.join(", ")}), e.g. at (${h.example.x},${h.example.y}).`;
      }),
    ] : []),
    ...p.slice.map(s => {
      const x = worldToTile(s.x), y = worldToTile(s.y);
      const tiles = s.patrol ?? [];
      const outside = tiles.length && !tiles.some(t=>t.x===x && t.y===y);
      const summary = `#${s.id} "${s.name}" (${s.staffType}) at tile (${x},${y})`;
      if (s.staffType === "mechanic") return summary + (tiles.length ? " " + (s.patrolMode ?? "auto") + (outside ? " outside patrol" : "") : " roaming");
      if (s.staffType !== "handyman") return summary;
      const sectors = analysis.zones.filter(z=>tiles.some(t=>Math.floor(t.x/16)===Math.floor(z.centerX/16)
        && Math.floor(t.y/16)===Math.floor(z.centerY/16))).map(z=>z.id);
      const area = tiles.length ? `${s.patrolMode ?? "auto"}, ${tiles.length} tiles in zones ${sectors.join(",")}${outside?", outside patrol":""}` : "roaming";
      const stats = report?.workers.get(s.id);
      const details = [area];
      if (!(s.orders & 1)) details.push("sweeping disabled");
      if (stats?.persistent) details.push(`${stats.persistent} persistent in patrol`);
      if (stats?.elapsed && (stats.sweeps || stats.persistent)) details.push(`recent sweeps ${stats.sweeps}`);
      if (stats?.previousBacklog !== undefined && (stats.previousBacklog || stats.persistent))
        details.push("patrol backlog ~1 week " + stats.previousBacklog + " → " + stats.persistent);
      if (stats?.elapsed && stats.bins) details.push(`recent bins ${stats.bins}`);
      if (s.litterSwept) details.push(`${s.litterSwept} swept total`);
      if (s.binsEmptied) details.push(`${s.binsEmptied} bins emptied total`);
      if (s.gardensWatered) details.push(`${s.gardensWatered} watered total`);
      return `${summary} — ${details.join(", ")}.`;
    }),
  ];
  if (p.totalPages > 1) {
    lines.push(
      pageFooter(`inspect_park(topic="staff", page=${p.page + 1})`, p.page, p.totalPages, p.start, p.end, staff.length),
    );
  }
  return lines.join("\n");
}

function researchReport(world: DirectorWorldView, requestedPage: number): string {
  const { research } = world;
  const p = paginate(research.inventedRides, requestedPage, INSPECT_LIST_PAGE_SIZE);
  const lines = [
    ...(p.page === 1 ? [`Research funding level: ${research.funding}/3 | Priorities: ${research.priorities.join(", ") || "none"}`] : []),
    `Invented rides (${research.inventedRides.length}): ${p.slice
      .map((r) => `${r.name} [${r.category}]`)
      .join(", ")}`,
  ];
  if (p.totalPages > 1) {
    lines.push(
      pageFooter(
        `inspect_park(topic="research", page=${p.page + 1})`,
        p.page,
        p.totalPages,
        p.start,
        p.end,
        research.inventedRides.length,
      ),
    );
  }
  return lines.join("\n");
}
