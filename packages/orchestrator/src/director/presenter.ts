import {
  RideType,
  THOUGHT_ITEM_NONE,
  worldToTile,
  type InventedRideInfo,
  type ParkDate,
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

export function formatDollars(tenths: number): string {
  const neg = tenths < 0;
  const abs = Math.abs(tenths);
  const dollars = abs / 10;
  const formatted = Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2);
  return `${neg ? "-" : ""}$${formatted}`;
}

export function formatDate(date: ParkDate): string {
  const m = MONTHS[date.month] ?? `M${date.month + 1}`;
  return `${m} ${date.day}, Yr ${date.year}`;
}

export function formatParkBrief(world: DirectorWorldView): string {
  const { snapshot, rides, analysis, guests } = world;
  const lines = [
    `Park: ${snapshot.parkName} (${snapshot.parkOpen ? "OPEN" : "CLOSED"}) | ${formatDate(snapshot.date)}`,
    `Cash: ${formatDollars(snapshot.cash)} (Loan: ${formatDollars(snapshot.bankLoan)}/${formatDollars(snapshot.maxBankLoan)}) | Rating: ${snapshot.rating}/999 | Guests: ${snapshot.guests}`,
    `Rides/Stalls: ${rides.length} | Weather: ${snapshot.weather.current} (${snapshot.weather.temperature}C)`,
    `Objective: ${snapshot.scenario.objectiveType} (by Yr ${snapshot.scenario.objectiveYear}, status=${snapshot.scenario.status})`,
  ];

  if (analysis.bottlenecks.length > 0) {
    lines.push(
      `Alerts: ${analysis.bottlenecks
        .slice(0, 3)
        .map((b) => b.message)
        .join(" | ")}`,
    );
  } else if (guests.topThoughts.length > 0) {
    lines.push(
      `Top guest thoughts: ${guests.topThoughts
        .slice(0, 3)
        .map((t) => `${t.type} (x${t.count})`)
        .join(", ")}`,
    );
  }
  if (world.availableSceneryStyles && world.availableSceneryStyles.length > 0) {
    lines.push(`Scenery styles: ${world.availableSceneryStyles.join(", ")}`);
  }
  lines.push(
    "Controls: start_build(category[, item_number]) builds gentle_ride, thrill_ride, shop_stall, facilities, prebuilt_coaster, custom_coaster (optional sync_with_ride_id for dueling), transport_ride, or path_expansion; choose_site/finish_coaster accept color_theme.",
    "Park ops: manage_staff (optional zone_id), manage_finances (loan, entry fee, research, ads incl. ride_voucher), update_ride, demolish_ride, furnish_area, decorate_area, terraform_zone, focus_camera, inspect_park.",
  );
  return lines.join("\n");
}

export function formatInspectReport(topic: InspectTopic, world: DirectorWorldView, requestedPage = 1): string {
  const { snapshot, rides, guests, staff, research, analysis } = world;

  switch (topic) {
    case "finances":
      return [
        `Finances for ${snapshot.parkName}:`,
        `- Cash: ${formatDollars(snapshot.cash)}`,
        `- Bank loan: ${formatDollars(snapshot.bankLoan)} / max ${formatDollars(snapshot.maxBankLoan)}`,
        `- Park value: ${formatDollars(snapshot.parkValue)} | Company value: ${formatDollars(snapshot.companyValue)}`,
        `- Park entry fee: ${formatDollars(snapshot.entranceFee)}`,
      ].join("\n");

    case "guests": {
      const lines = [
        `Guests in park: ${guests.totalInPark} (Lost: ${guests.lostCount}, Hungry: ${guests.hungryCount}, Thirsty: ${guests.thirstyCount}, Toilet: ${guests.toiletCount}, Tired: ${guests.tiredCount}, Nauseous: ${guests.nauseousCount})`,
      ];
      if (guests.topThoughts.length > 0) {
        lines.push(
          "Top thoughts: " +
            guests.topThoughts
              .slice(0, 5)
              .map((t) => {
                const rideName =
                  t.item !== THOUGHT_ITEM_NONE ? rides.find((r) => r.id === t.item)?.name : undefined;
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
              .map((g) => `#${g.id} "${g.name}"${g.isLost ? " [LOST]" : ""}${g.topThought ? ` (${g.topThought})` : ""}`)
              .join("; "),
        );
      }
      return lines.join("\n");
    }

    case "rides": {
      if (rides.length === 0) return "No rides or stalls built yet.";
      const p = paginate(rides, requestedPage, INSPECT_LIST_PAGE_SIZE);
      const lines = [
        `Rides & Stalls (${rides.length}):`,
        ...p.slice.map((r) => {
          const price =
            r.type === RideType.INFORMATION_KIOSK && r.price[0] !== undefined && r.price[1] !== undefined
              ? `${formatDollars(r.price[0])}/${formatDollars(r.price[1])}`
              : r.price[0] !== undefined
                ? formatDollars(r.price[0])
                : "$0";
          const customerLabel =
            r.classification === "stall"
              ? "sales"
              : r.classification === "facility"
                ? "visitors"
                : "riders";
          const ein =
            r.excitement > 0
              ? ` | E=${(r.excitement / 100).toFixed(2)} I=${(r.intensity / 100).toFixed(2)} N=${(r.nausea / 100).toFixed(2)}`
              : "";
          return `#${r.id} "${r.name}" [${r.classification}, ${r.status}] price=${price} profit=${formatDollars(r.totalProfit)} ${customerLabel}=${r.totalCustomers}${ein}`;
        }),
      ];
      if (p.totalPages > 1) {
        lines.push(
          pageFooter(`inspect_park(topic="rides", page=${p.page + 1})`, p.page, p.totalPages, p.start, p.end, rides.length),
        );
      }
      return lines.join("\n");
    }

    case "staff": {
      if (staff.length === 0) return "No staff hired yet.";
      const p = paginate(staff, requestedPage, INSPECT_LIST_PAGE_SIZE);
      const lines = [
        `Staff (${staff.length}):`,
        ...p.slice.map((s) => `#${s.id} "${s.name}" (${s.staffType}) at tile (${worldToTile(s.x)},${worldToTile(s.y)})`),
      ];
      if (p.totalPages > 1) {
        lines.push(
          pageFooter(`inspect_park(topic="staff", page=${p.page + 1})`, p.page, p.totalPages, p.start, p.end, staff.length),
        );
      }
      return lines.join("\n");
    }

    case "research": {
      const p = paginate(research.inventedRides, requestedPage, INSPECT_LIST_PAGE_SIZE);
      const lines = [
        `Research funding level: ${research.funding}/3 | Priorities: ${research.priorities.join(", ") || "none"}`,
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

    case "scenario":
      return [
        `Scenario: ${snapshot.scenario.name} (${snapshot.scenario.filename})`,
        `Status: ${snapshot.scenario.status} | Objective: ${snapshot.scenario.objectiveType}`,
        `Targets: guests=${snapshot.scenario.objectiveGuests}, parkValue=${formatDollars(snapshot.scenario.objectiveParkValue)}, by Year ${snapshot.scenario.objectiveYear}`,
      ].join("\n");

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
              `#${z.id} ${z.name} at (${z.centerX},${z.centerY}) — buildable=${z.buildableTiles} tiles, traffic=${z.trafficScore}, rides=[${z.rideIds.join(",")}]`,
          ),
        ];
  if (availableSceneryStyles && availableSceneryStyles.length > 0) {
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
}

export function formatBuildCatalog(category: BuildCategory, options: BuildMenuOption[], requestedPage = 1): string {
  if (options.length === 0) {
    return `No unlocked or placeable options currently available in ${category}.`;
  }
  const p = paginate(options, requestedPage, BUILD_CATALOG_PAGE_SIZE);
  const lines = [
    `Available ${category} options (call start_build with category="${category}" and item_number):`,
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
    `Call choose_site(menu_id=${menuId}, choice=1..${proposals.length}), preview_site, or cancel_build.`,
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
    `Call resolve_event(event_id=${crisis.eventId}, choice=1..${crisis.options.length}).`,
  ].join("\n");
}

export function formatCoasterBuilderState(draft: CoasterBuilderView): string {
  const lines: string[] = [
    `COASTER_BUILDER (step_id=${draft.stepId}) for "${draft.rideName}" (${draft.rideTypeName}, ${
      draft.isClosed ? "CIRCUIT CLOSED" : `OPEN ENDED, ${draft.distanceToStationTiles} tiles to station`
    }):`,
    `Sections: ${draft.sectionCount} (${draft.pieceCount} pcs, ${draft.sim.rideLengthMeters}m) | Head: ${draft.headSpeedMph} mph, ${draft.headHeightFt >= 0 ? "+" : ""}${draft.headHeightFt}ft | Max speed: ${draft.sim.maxSpeedMph} mph`,
    `G-forces: +${draft.sim.maxPositiveG.toFixed(1)}G / ${draft.sim.minVerticalG.toFixed(1)}G vert, ${draft.sim.maxLateralG.toFixed(1)}G lat | Lift: ${draft.liftSpeedMph} mph | Trains: ${draft.numTrains}x${draft.numCarsPerTrain} | Mode: ${draft.mode}`,
  ];

  if (draft.sim.ratings) {
    const r = draft.sim.ratings;
    lines.push(
      `Simulated Ratings: Excitement=${(r.excitement / 100).toFixed(2)}, Intensity=${(r.intensity / 100).toFixed(2)}, Nausea=${(r.nausea / 100).toFixed(2)} | Drops: ${draft.sim.drops}, Inversions: ${draft.sim.inversions}`,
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
      lines.push(`${o.choice}. ${o.label} — ${o.preview}${warn}`);
    }
  } else if (draft.isClosed) {
    lines.push(
      `Circuit is closed! Call finish_coaster(name, open_immediately=true/false), tune_coaster, apply_fix, or undo_elements.`,
    );
  } else {
    lines.push(`No forward elements available from here; call undo_elements or scrap_coaster.`);
  }

  return lines.join("\n");
}
