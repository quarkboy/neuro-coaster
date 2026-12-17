import { designTraits } from "../coaster-discovery.ts";
import { COST_MARGIN } from "../build-executor.ts";
import { formatDollars } from "../currency.ts";
import { plantFreeGrid } from "../../solver/vegetation.ts";
import { coasterEntries, coasterGoal } from "../scenario.ts";
import { previewPlants, plantsFor, clearingFor, pendingPlant, clearingLabel, type Clearing } from "./vegetation.ts";
import {
  RideMode, RideType,
  TILE_SIZE,
  TrackElemType,
  manhattan,
  tileKey,
  tileToWorld,
  type EngineActionCall,
  type InventedRideInfo,
  type TileXY,
} from "@neuro-coaster/protocol";
import { isCustomCoasterEligible } from "../../coaster/catalog.ts";
import type { SyncPartnerInfo } from "../../coaster/draft-options.ts";
import { computePieceTimeline, orderRideTrackPieces, planSyncedParallelStationSites } from "../../coaster/dueling.ts";
import { describeStationSite } from "../../coaster/messages.ts";
import { CoasterDraftSession } from "../../coaster/session.ts";
import {
  hutClearanceSpans,
  planCustomCoasterStationSites,
  plannedPathTilesToSpans,
  starterFootprint,
  type CustomCoasterStationSite,
} from "../../coaster/station-sites.ts";
import { bindStep, type BuildPlan } from "../../solver/build-plan.ts";
import { FLAT_RIDE_SPECS, isFacilityRideType, planFlatRideAt, planFlatRideSites } from "../../solver/flat-rides.ts";
import { planPathExpansions } from "../../solver/path-expansion.ts";
import { pathSteps } from "../../solver/track-steps.ts";
import { quoteDesign } from "../../solver/design-quote.ts";
import { aboveScenery, matchTd6ToInventedRide, planTd6At, planTd6Sites } from "../../solver/td6-placement.ts";
import { designHelp, designRide } from "../../solver/ride-design.ts";
import { customRideLayouts } from "../../solver/custom-rides.ts";
import type { TrackDesign } from "../../solver/td6-placement.ts";
import { isPointToPointTransport, planTransportRideRoutes, planTransportRouteAt } from "../../coaster/transport.ts";
import type { TrackHead } from "../../solver/track-walker.ts";
import { volumeFree, type TileGrid } from "../../world/tile-grid.ts";
import type { SiteProposal } from "../engine.ts";
import type { BuildMenuOption } from "../presenter.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import type { BuildCategory } from "../schemas.ts";
import type { CatalogDesign, StaticCatalog } from "./catalog.ts";
import type { LiveContext } from "./context.ts";
import { siteMessages } from "../messages.ts";

/** Sites offered per placement menu. */
const MAX_PROPOSALS = 5;
/** Coaster proposals with the same rotation must be at least this far apart (tiles). */
const MIN_COASTER_PROPOSAL_SPACING = 4;
/** Proposals within this distance of the first are framed together by the camera (tiles). */
const FRAME_RADIUS_TILES = 16;

/**
 * What a proposal needs to be built later, possibly on a map that has
 * changed. It travels in `SiteProposal.payload`, which only this folder reads.
 */
type ProposalPayload = BuildPlanPayload | CoasterStationPayload;

export interface BuildPlanPayload {
  kind: "build_plan";
  interactive?: InventedRideInfo;
  plan: BuildPlan;
  /** World-model revision the plan was made against. */
  clearance?: Clearing;
  revision: number;
  /** Plans the same build at the same site on a newer grid; null if it no longer fits. */
  replan: (grid: TileGrid) => BuildPlan | null;
}

export interface CoasterStationPayload {
  kind: "custom_coaster_station";
  stationSite: CustomCoasterStationSite;
  /** World-model revision the site was found against. */
  clearance?: Clearing;
  revision: number;
  /** The existing ride this station sits beside and departs with, when there is one. */
  syncPartner?: SyncPartnerInfo;
}

/** The payload of a proposal made by this engine. */
export function payloadOf(proposal: SiteProposal): ProposalPayload {
  return proposal.payload as ProposalPayload;
}

/** True when any tile in `tiles` is currently soft-reserved by another agent. */
export function overlapsReservedTiles(tiles: readonly TileXY[], reservedKeys: ReadonlySet<string>): boolean {
  if (reservedKeys.size === 0) return false;
  return tiles.some((t) => reservedKeys.has(tileKey(t.x, t.y)));
}

function finalizeProposals(unreserved: SiteProposal[], contested: SiteProposal[]): SiteProposal[] {
  const chosen = unreserved.length > 0 ? unreserved : contested;
  return chosen.slice(0, MAX_PROPOSALS).map((p, i) => ({ ...p, choice: i + 1 }));
}

/** What a category's site search is given. */
interface ProposeRequest {
  rejected: { supports: boolean; minimum: number };
  original: TileGrid;
  grid: TileGrid;
  /** World-model revision of `grid`. */
  revision: number;
  catalog: StaticCatalog;
  world: DirectorWorldView;
  /** The catalog entry Neuro picked; null for categories without a catalog. */
  option: BuildMenuOption | null;
  syncWithRideId?: number;
  preferTunnels?: boolean;
  reservedKeys: ReadonlySet<string>;
}

interface ProposeResult {
  noFit?: boolean;
  feedback?: string;
  itemName: string;
  proposals: SiteProposal[];
}

/**
 * How one build category lists what can be built and finds sites for it.
 * Adding a category means adding an entry to `PROPOSERS`.
 */
interface CategoryProposer {
  list(ctx: LiveContext, world: DirectorWorldView): Promise<BuildMenuOption[]> | BuildMenuOption[];
  propose(ctx: LiveContext, req: ProposeRequest): Promise<ProposeResult>;
}

type SiteSearch = { existingRides: DirectorWorldView["rides"]; heatCells: DirectorWorldView["guests"]["heatCells"] };

function siteSearch(world: DirectorWorldView, type?: number): SiteSearch {
  const need = type === RideType.FOOD_STALL ? "hungry" : type === RideType.DRINK_STALL ? "thirsty" : undefined;
  const cells = world.guests.heatCells;
  // Among busy sites, favour guests who currently need this product.
  const heatCells = need && cells.some(c => c[need]) ?
    cells.map(c => ({ ...c, count: Math.round(c.count * 0.25) + (c[need] ?? 0) * 2 })) : cells;
  return { existingRides: world.rides, heatCells };
}

const NO_ITEM: ProposeResult = { itemName: "Unknown", proposals: [] };

/** Flat rides, stalls and facilities of one research category. */
function flatRideProposer(
  researchCategory: InventedRideInfo["category"],
  filter?: (item: InventedRideInfo) => boolean,
): CategoryProposer {
  return {
    list: (_ctx, world) =>
      world.research.inventedRides
        .filter((item) => item.category === researchCategory && FLAT_RIDE_SPECS[item.rideType] && (!filter || filter(item)))
        .map((item, i) => ({ number: i + 1, label: item.name, rideItem: item })),

    async propose(ctx, { grid, revision, catalog, world, option, reservedKeys }) {
      const item = option?.rideItem;
      if (!item) return NO_ITEM;
      const unreserved: SiteProposal[] = [];
      const contested: SiteProposal[] = [];
      const clearance = grid.construction?.heightCap
        ? (await ctx.catalog.coasterSpec(item.rideType, item.objectIndex))?.clearanceHeight : undefined;
      for (const { site, plan, elevated } of planFlatRideSites(grid, item, catalog.pathStyle, siteSearch(world,item.rideType))) {
        if (site.tiles.some(t=>grid.get(t.x,t.y)?.spans?.some(s=>s.kind==="large_scenery"))) continue;
        const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
        if (reserved && contested.length >= MAX_PROPOSALS) continue;
        if (clearance && site.tiles.some(p => !grid.permits(grid.get(p.x,p.y)!, plan.baseZ, plan.baseZ + clearance))) continue;
        if (!(await pathsAccepted(ctx, grid, footpathCalls(plan)))) continue;
        const anchor = { x: site.x, y: site.y, baseZ: site.baseZ, nearestPathZ: site.nearestPathZ, tiles: site.tiles };
        const proposal = makeProposal(0, {
          summary: siteMessages.flatRide({
            x: site.x,
            y: site.y,
            pathDist: site.nearestPathDist,
            pathTiles: plan.exitTiles + plan.queueTiles,
            elevatedZ: elevated ? plan.baseZ : undefined,
            score: site.score,
          }),
          cost: 0,
          plan,
          revision,
          replan: (g) => planFlatRideAt(g, item, catalog.pathStyle, anchor, plan.baseZ),
        });
        if (reserved) {
          contested.push(proposal);
        } else {
          unreserved.push(proposal);
          if (unreserved.length >= MAX_PROPOSALS) break;
        }
      }
      return { itemName: item.name, proposals: finalizeProposals(unreserved, contested) };
    },
  };
}

const PROPOSERS: Record<BuildCategory, CategoryProposer> = {
  gentle_ride: flatRideProposer("gentle"),
  thrill_ride: flatRideProposer("thrill"),
  shop_stall: flatRideProposer("shop", (item) => !isFacilityRideType(item.rideType)),
  facilities: flatRideProposer("shop", (item) => isFacilityRideType(item.rideType)),

  custom_ride: {
    list(_ctx, world) {
      return world.research.inventedRides.flatMap((rideItem) =>
        customRideLayouts(rideItem.rideType).map((layout) => ({
          label: `${layout.name} (${rideItem.name})`, rideItem, layoutName: layout.name,
        })),
      ).map((item, i) => ({ ...item, number: i + 1 }));
    },
    async propose(ctx, req) {
      const ride = req.option?.rideItem;
      if (!ride) return NO_ITEM;
      let layout = customRideLayouts(ride.rideType).find((l) => l.name === req.option?.layoutName);
      const design = req.option?.design;
      if (design?.trim().toLowerCase() === "draft" && layout) {
        const proposals = await proposeTd6Sites(ctx, layout, ride, req);
        for (const proposal of proposals) {
          const payload = payloadOf(proposal);
          if (payload.kind === "build_plan") payload.interactive = ride;
          proposal.summary = "Draft start (example footprint) " + proposal.summary;
        }
        return { itemName: ride.name + " draft", proposals };
      }
      if (design !== undefined) {
        const spec = await ctx.catalog.coasterSpec(ride.rideType, ride.objectIndex);
        if (!spec) return NO_ITEM;
        if (design.trim() === "?") return { itemName: ride.name, proposals: [],
          feedback: designHelp(ride.rideType, spec.supportedTrackTypes) };
        try {
          layout = designRide(ride.rideType, design, spec.supportedTrackTypes, req.catalog.segmentsByType);
        } catch (error) {
          return { itemName: ride.name, proposals: [], feedback: String(error) };
        }
      }
      if (!layout) return NO_ITEM;
      const itemName = design ? `${ride.name} (${layout.trackElements.length} pieces)` : req.option!.label;
      return { itemName, proposals: await proposeTd6Sites(ctx, layout, ride, req) };
    },
  },

  prebuilt_coaster: {
    async list(ctx, world) {
      const byType = new Map<number, Array<{ td6: CatalogDesign; ride: InventedRideInfo }>>();
      for (const td6 of ctx.catalog.designs()) {
        const ride = matchTd6ToInventedRide(td6, world.research.inventedRides);
        if (ride?.category !== "rollercoaster") continue;
        const group = byType.get(ride.rideType) ?? [];
        group.push({ td6, ride });
        byType.set(ride.rideType, group);
      }
      const queues = [...byType.values()].map((group) =>
        group.sort((a, b) => a.td6.trackElements.length - b.td6.trackElements.length),
      );
      const ordered: Array<{ td6: CatalogDesign; ride: InventedRideInfo }> = [];
      let idx = 0;
      while (true) {
        let added = false;
        for (const group of queues) {
          if (idx < group.length) {
            ordered.push(group[idx]!);
            added = true;
          }
        }
        if (!added) break;
        idx++;
      }
      const goal = coasterGoal(world.snapshot);
      const occupied = new Set(coasterEntries(world).filter(e => e.qualifies).map(e => e.ride.operation!.objectIndex));
      return ordered.map(({ td6, ride }, i) => ({
        number: i + 1,
        label: siteMessages.designOption({
          name: td6.name,
          rideName: ride.name,
          sizeX: td6.spaceRequiredX,
          sizeY: td6.spaceRequiredY,
          excitement: td6.excitement,
        }) + (td6.saved ? " · player-saved design" : "") + (td6.lengthMetres ? ` · saved length ${td6.lengthMetres}m` : " · length unknown") +
          (goal?.length && td6.lengthMetres && td6.lengthMetres < goal.length ? " · below target length" : "") +
          (occupied.has(ride.objectIndex) ? " · duplicate entry, adds 0 to goal" : ""),
        rideItem: ride,
        td6Name: td6.name,
      }));
    },
    async propose(ctx, req) {
      const { option } = req;
      const ride = option?.rideItem;
      if (!ride) return NO_ITEM;
      const td6 = ctx.catalog.designs().find((d) =>
        d.name === option.td6Name && matchTd6ToInventedRide(d, [ride]));
      if (!td6) return { itemName: option.label, proposals: [] };
      return { itemName: td6.name, proposals: await proposeTd6Sites(ctx, td6, ride, req) };
    },
  },

  custom_coaster: {
    async list(ctx, world) {
      const caps = await ctx.client.coasterCapabilities();
      if (!caps.available) return [];
      const { segmentsByType } = await ctx.catalog.load();
      const options: BuildMenuOption[] = [];
      const occupied = new Set(coasterEntries(world).filter(e => e.qualifies).map(e => e.ride.operation!.objectIndex));
      for (const ride of world.research.inventedRides) {
        if (ride.category !== "rollercoaster") continue;
        const spec = await ctx.catalog.coasterSpec(ride.rideType, ride.objectIndex);
        if (!spec || !isCustomCoasterEligible(spec)) continue;
        options.push({
          number: options.length + 1,
          label: siteMessages.coasterOption({
            rideName: ride.name,
            maxHeightFt: Math.round(spec.maxHeight * 5),
            ...designTraits(spec, segmentsByType),
          }) + (occupied.has(ride.objectIndex) ? " · duplicate entry, adds 0 to goal" : ""),
          rideItem: ride,
        });
      }
      return options;
    },
    async propose(ctx, req) {
      const rideItem = req.option?.rideItem;
      if (!rideItem) return NO_ITEM;
      return { itemName: rideItem.name, proposals: await proposeCoasterStationSites(ctx, rideItem, req) };
    },
  },

  transport_ride: {
    async list(ctx, world) {
      const options: BuildMenuOption[] = [];
      for (const ride of world.research.inventedRides) {
        if (ride.category !== "transport") continue;
        const spec = await ctx.catalog.coasterSpec(ride.rideType, ride.objectIndex);
        if (!spec || !spec.hasTrack) continue;
        if (
          !spec.modes.includes(RideMode.CONTINUOUS_CIRCUIT) &&
          !spec.modes.includes(RideMode.STATION_TO_STATION)
        ) {
          continue;
        }
        const hasTurn =
          spec.supportedTrackTypes.includes(TrackElemType.LEFT_QUARTER_TURN_3_TILES) ||
          spec.supportedTrackTypes.includes(TrackElemType.LEFT_QUARTER_TURN_1_TILE) ||
          spec.supportedTrackTypes.includes(TrackElemType.LEFT_QUARTER_TURN_5_TILES);
        if (!spec.supportedTrackTypes.includes(TrackElemType.BEGIN_STATION) || !hasTurn) {
          continue;
        }
        options.push({
          number: options.length + 1,
          label: siteMessages.transportOption(ride.name, isPointToPointTransport(spec)),
          rideItem: ride,
        });
      }
      return options;
    },
    async propose(ctx, req) {
      const rideItem = req.option?.rideItem;
      if (!rideItem) return NO_ITEM;
      return { itemName: rideItem.name, proposals: await proposeTransportRoutes(ctx, rideItem, req) };
    },
  },

  path_expansion: {
    list: () => [{ number: 1, label: siteMessages.pathOption() }],
    async propose(ctx, req) {
      return { itemName: "Path Expansion", proposals: await proposePathExpansions(ctx, req) };
    },
  },
};

/** The numbered catalog of what can be built in `category` right now. */
export async function listBuildCatalog(
  ctx: LiveContext,
  category: BuildCategory,
  world: DirectorWorldView,
): Promise<BuildMenuOption[]> {
  return ctx.catalog.numberOptions(category, await PROPOSERS[category].list(ctx, world));
}

/** Finds sites for the chosen item and shows them on stage. */
export async function proposeSites(
  ctx: LiveContext,
  category: BuildCategory,
  option: BuildMenuOption | null,
  world: DirectorWorldView,
  opts: { syncWithRideId?: number; preferTunnels?: boolean } = {},
): Promise<ProposeResult> {
  const [catalog, original, reservationsRes] = await Promise.all([
    ctx.catalog.load(),
    ctx.world.getGrid(),
    typeof ctx.client.listReservations === "function"
      ? ctx.client.listReservations(true).catch(() => ({ reservations: [] }))
      : Promise.resolve({ reservations: [] }),
  ]);
  const reservedKeys = new Set<string>();
  for (const res of reservationsRes.reservations) {
    if (ctx.agentId && res.agentId === ctx.agentId) continue;
    for (const tile of res.tiles) {
      reservedKeys.add(tileKey(tile.x, tile.y));
    }
  }
  const revision = ctx.world.getRevision();
  // Keep the existing route whenever it fits, especially for authored
  // track layouts whose station geometry constrains both approaches.
  const rejected = { supports: false, minimum: Infinity };
  const propose = (grid: TileGrid) => PROPOSERS[category].propose(ctx, {
    rejected,
    original,
    grid,
    revision,
    catalog,
    world,
    option,
    syncWithRideId: opts.syncWithRideId,
    preferTunnels: opts.preferTunnels,
    reservedKeys,
  });
  const result = await propose(original);
  const flat = ["gentle_ride","thrill_ride","shop_stall","facilities"].includes(category);
  const canExpand = flat || category === "path_expansion" || !result.proposals.length;
  const grid = canExpand ? await previewPlants(ctx, original, reservedKeys,
    !!world.snapshot.rules?.restrictions.includes("forbidTreeRemoval")) : original;
  const alternatives = grid === original ? [] : (await propose(grid)).proposals;
  const accepted: SiteProposal[] = [];
  const candidates = [...result.proposals,...alternatives];
  for (const p of candidates) {
    if (accepted.length === MAX_PROPOSALS) break;
    if (alternatives.includes(p) && accepted.some(a => a.focus.x === p.focus.x && a.focus.y === p.focus.y && a.focus.z === p.focus.z)) continue;
    const cells = p.tiles.map(t => grid.get(t.x,t.y));
    const payload = payloadOf(p);
    const paths = payload.kind === "build_plan" ? payload.plan.steps.filter(s => s.call.action === "footpathplace")
      : [...payload.stationSite.queue,...payload.stationSite.exitPath].map(t=>({tile:t,z:t.baseZ}));
    const pathTiles = new Map(paths.map(s=>[tileKey(s.tile!.x,s.tile!.y),s.z]));
    const targets = p.tiles.filter(t => {
      const key = tileKey(t.x,t.y);
      const z = pathTiles.get(key);
      if (payload.kind === "build_plan" && payload.plan.trackIntervals) {
        const spans = payload.plan.trackIntervals.get(key);
        if (spans && !aboveScenery(original, t.x, t.y, spans)) return true;
        if (spans && z === undefined && !payload.plan.steps.some(s =>
          (s.kind === "entrance" || s.kind === "exit") && s.tile?.x === t.x && s.tile.y === t.y)) return false;
      }
      if (z !== undefined) return z >= (grid.get(t.x,t.y)?.surfaceZ ?? 0);
      return payload.kind === "custom_coaster_station" || payload.plan.kind === "flat_ride" || payload.plan.kind === "stall" ||
        payload.plan.kind === "td6_coaster" || payload.plan.kind === "custom_ride";
    });
    if (flat && targets.some(t => grid.get(t.x,t.y)?.hasScenery)) continue;
    const clearance = await clearingFor(ctx,grid,targets);
    if (clearance) {
      if (!Number.isFinite(clearance.cost)) continue;
      const needed = p.cost + clearance.cost + (category === "prebuilt_coaster" ? COST_MARGIN : 0);
      if (!world.snapshot.attendance?.noMoney && needed > world.snapshot.cash) {
        rejected.minimum = Math.min(rejected.minimum, needed);
        continue;
      }
      payload.clearance = clearance;
      p.summary += " (" + clearingLabel(clearance) + ", path checked after clearing)";
      p.tiles = [...p.tiles, ...clearance.edits.flatMap(e => e.points)];
      p.cost += clearance.cost;
    }
    p.choice = accepted.length + 1;
    accepted.push(p);
    const buried = payload.kind === "build_plan" && payload.plan.steps.some(step =>
      step.tile && step.z !== undefined && step.z < (grid.get(step.tile.x, step.tile.y)?.surfaceZ ?? 0));
    const wetStation = payload.kind === "custom_coaster_station" &&
      payload.stationSite.stationTiles.some(t => grid.get(t.x,t.y)?.waterHeight);
    const routes = [
      buried && "underground section",
      cells.some(t => t?.hasRights && !t.owned) && "uses construction rights",
      wetStation ? "station over water" : cells.some(t => t?.waterHeight) && "crosses water",
    ].filter(Boolean);
    if (routes.length) p.summary += " (" + routes.join(", ") + ")";
  }
  if (option?.rideItem && (category === "prebuilt_coaster" || category === "custom_coaster") &&
      coasterEntries(world).some(e => e.qualifies && e.ride.operation!.objectIndex === option.rideItem!.objectIndex)) {
    result.itemName += " (duplicate entry, adds 0 to goal)";
  }
  if (!accepted.length && category === "prebuilt_coaster") {
    result.noFit = !!option?.td6Name && !Number.isFinite(rejected.minimum);
    if (Number.isFinite(rejected.minimum)) {
      result.feedback = `No affordable site found for ${result.itemName}. Cheapest estimate including margin ~${formatDollars(rejected.minimum)}, cash ${formatDollars(world.snapshot.cash)}.`;
    } else if (rejected.supports) {
      result.feedback = `No valid site found for ${result.itemName}. Terrain exceeded the support limit at candidate sites. Try a different design or flatter ground.`;
    }
  }
  result.proposals = accepted;
  await showProposals(ctx, result.proposals);
  return result;
}

/**
 * True when the game accepts every footpath in `calls` as things stand. The
 * connecting paths are the part of a plan most likely to disagree with the
 * engine, so they are checked before a site is offered.
 */
async function pathsAccepted(ctx: LiveContext, grid: TileGrid, calls: EngineActionCall[]): Promise<boolean> {
  calls = calls.filter(c => !pendingPlant(grid,c));
  if (calls.length === 0) return true;
  const dry = await ctx.client.queryBatch(calls);
  return dry.results.length === calls.length && dry.results.every((r) => r.ok);
}

function footpathCalls(plan: BuildPlan): EngineActionCall[] {
  return plan.steps.filter((s) => s.call.action === "footpathplace").map((s) => s.call);
}

async function proposeTransportRoutes(
  ctx: LiveContext,
  rideItem: InventedRideInfo,
  { grid, revision, catalog, world, reservedKeys }: ProposeRequest,
): Promise<SiteProposal[]> {
  const spec = await ctx.catalog.coasterSpec(rideItem.rideType, rideItem.objectIndex);
  if (!spec) return [];

  const { segmentsByType, pathStyle } = catalog;
  const routes = planTransportRideRoutes(grid, rideItem, spec, segmentsByType, pathStyle, siteSearch(world));
  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  for (const route of routes) {
    const reserved = overlapsReservedTiles(route.plan.footprint, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;
    if (!(await pathsAccepted(ctx, grid, footpathCalls(route.plan)))) continue;
    const proposal = makeProposal(0, {
      summary: route.summary,
      cost: 0,
      plan: route.plan,
      revision,
      replan: (g) => planTransportRouteAt(g, rideItem, spec, segmentsByType, pathStyle, route.stations)?.plan ?? null,
    });
    if (reserved) {
      contested.push(proposal);
    } else {
      unreserved.push(proposal);
      if (unreserved.length >= MAX_PROPOSALS) break;
    }
  }
  return finalizeProposals(unreserved, contested);
}

/**
 * The ride a new coaster is to duel with: where its station is, and when its
 * train is where along its track. Null when the ride or its track cannot be read.
 *
 * The partner is simulated as it is set up to run (its own vehicles, mode,
 * lift speed and trains). If that simulation fails there is no timeline, so
 * the new coaster still gets its parallel station but no near-miss stars.
 */
async function readSyncPartner(
  ctx: LiveContext,
  rideId: number,
  { catalog, world }: ProposeRequest,
): Promise<{ partner: SyncPartnerInfo; stationOrigin: TrackHead } | null> {
  const ride = world.rides.find((r) => r.id === rideId);
  if (!ride?.operation) return null;
  const { pieces } = await ctx.client.getRideTracks(rideId);
  const ordered = orderRideTrackPieces(pieces, catalog.segmentsByType);
  if (!ordered) return null;

  const { operation } = ride;
  const sim = await ctx.client
    .coasterSimulate({
      rideType: ride.type,
      rideObject: operation.objectIndex,
      pieces: ordered.ordered,
      mode: operation.mode,
      liftSpeed: operation.liftHillSpeed,
      numTrains: operation.numTrains,
      numCarsPerTrain: operation.numCarsPerTrain,
      includeParkTerrain: true,
      excludeRideId: rideId,
    })
    .catch(() => null);
  const timeline = sim?.ok ? computePieceTimeline(ordered.ordered, sim) : [];
  return { partner: { rideId, name: ride.name, timeline, pieces: ordered.ordered }, stationOrigin: ordered.origin };
}

async function proposeCoasterStationSites(
  ctx: LiveContext,
  rideItem: InventedRideInfo,
  req: ProposeRequest,
): Promise<SiteProposal[]> {
  const { grid, revision, catalog, syncWithRideId, reservedKeys } = req;
  const spec = await ctx.catalog.coasterSpec(rideItem.rideType, rideItem.objectIndex);
  if (!spec) return [];

  let candidates: CustomCoasterStationSite[];
  let syncPartner: SyncPartnerInfo | undefined;
  if (syncWithRideId !== undefined) {
    const sync = await readSyncPartner(ctx, syncWithRideId, req);
    if (!sync) return [];
    syncPartner = sync.partner;
    candidates = planSyncedParallelStationSites(grid, rideItem, spec, sync.stationOrigin, catalog.segmentsByType);
  } else {
    candidates = planCustomCoasterStationSites(grid, rideItem, spec, catalog.segmentsByType, {
      preferTunnels: req.preferTunnels,
      maxSites: MAX_PROPOSALS * 2,
    });
  }

  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  for (const stationSite of candidates) {
    const tiles: TileXY[] = [
      ...stationSite.stationTiles,
      ...stationSite.queue,
      ...stationSite.exitPath,
      { x: stationSite.entrance.x, y: stationSite.entrance.y },
      { x: stationSite.exit.x, y: stationSite.exit.y },
    ];
    const reserved = overlapsReservedTiles(tiles, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;

    const pathCalls = [
      ...pathSteps(stationSite.exitPath, catalog.pathStyle),
      ...pathSteps(stationSite.queue, catalog.pathStyle),
    ].map(step => step.call);
    if (!(await pathsAccepted(ctx, grid, pathCalls))) continue;

    // The global vegetation preview is optimistic. Recheck against only the
    // plants that will actually appear in the priced removal plan.
    const viable = async (pendingTrack: boolean) => {
      const edits = plantsFor(grid, tiles);
      const local = edits.length ? plantFreeGrid(req.original, edits).grid : req.original;
      const pending = pendingTrack || stationSite.stationTiles.some(t => req.original.get(t.x, t.y)?.hasScenery);
      return CoasterDraftSession.canStart({
        client: ctx.client, stage: ctx.stage, getGrid: async () => local,
        segmentsByType: catalog.segmentsByType, pathStyle: catalog.pathStyle, syncPartner,
      }, stationSite, pending);
    };
    if (!await viable(false)) {
      if (grid === req.original) continue;
      // Where necessary include only trees intersecting a specific departure
      // and return, leaving scenery over tunnels and below bridges intact.
      const footprint = starterFootprint(grid, stationSite.origin, spec, catalog.segmentsByType, [
        ...hutClearanceSpans(stationSite.entrance, stationSite.exit),
        ...plannedPathTilesToSpans(stationSite),
      ], 2500);
      const blocked = footprint?.filter(t => !volumeFree(req.original.get(t.x, t.y)!, t.lowZ, t.highZ));
      if (!blocked?.length || !plantsFor(grid, blocked).length) continue;
      tiles.push(...blocked.map(({ x, y }) => ({ x, y })));
      if (!await viable(true)) continue;
    }

    const payload: CoasterStationPayload = {
      kind: "custom_coaster_station",
      stationSite,
      revision,
      ...(syncPartner ? { syncPartner } : {}),
    };
    const proposal: SiteProposal = {
      choice: 0,
      summary: syncPartner
        ? siteMessages.parallelTo(syncPartner.name, describeStationSite(stationSite))
        : describeStationSite(stationSite),
      cost: 0,
      focus: { x: stationSite.origin.x, y: stationSite.origin.y, z: stationSite.origin.z },
      tiles,
      payload,
    };
    if (reserved) {
      contested.push(proposal);
    } else {
      unreserved.push(proposal);
      if (unreserved.length >= MAX_PROPOSALS) break;
    }
  }
  return finalizeProposals(unreserved, contested);
}

async function proposeTd6Sites(
  ctx: LiveContext,
  td6: TrackDesign,
  rideItem: InventedRideInfo,
  { grid, revision, catalog, world, reservedKeys, rejected }: ProposeRequest,
): Promise<SiteProposal[]> {
  const { segmentsByType, pathStyle } = catalog;
  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  const accepted: Array<{ site: TileXY; rotation: number }> = [];
  const search = siteSearch(world);
  function* candidates() {
    for (const candidate of planTd6Sites(grid, td6, rideItem, segmentsByType, pathStyle, search)) {
      yield candidate;
      if (unreserved.length === MAX_PROPOSALS) break;
    }
    if (!("kind" in td6)) yield* planTd6Sites(grid, td6, rideItem, segmentsByType, pathStyle, search, true);
  }
  const sites = candidates();

  const spec = (await ctx.client.coasterCapabilities()).available
    ? await ctx.catalog.coasterSpec(rideItem.rideType, rideItem.objectIndex) : null;
  for (const { site, rotation, plan, elevated, pieces } of sites) {
    const checkSupports = !("kind" in td6) || site.tiles.some(t => grid.get(t.x, t.y)?.waterHeight);
    const trackCost = spec && checkSupports ? quoteDesign(grid, pieces, td6.trackElements, spec) : undefined;
    if (trackCost === null) {
      rejected.supports = true;
      continue;
    }
    const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;
    const tooClose = accepted.some(
      (a) => a.rotation === rotation && manhattan(a.site, site) < MIN_COASTER_PROPOSAL_SPACING,
    );
    if (tooClose) continue;
    const change = plan.diversion;
    if (change && (reserved || trackCost === undefined)) continue;
    const calls = footpathCalls(plan).filter(c => !pendingPlant(grid,c));
    if (change) calls.push(...pathSteps(change.bypass,pathStyle).map(s => s.call),
      ...change.remove.map(t => ({action:"footpathremove",args:{x:tileToWorld(t.x),y:tileToWorld(t.y),z:t.pathZ}})));
    const dry = await ctx.client.queryBatch(calls);
    if (dry.results.length !== calls.length || !dry.results.every((r) => r.ok)) continue;

    // Never depend on demolition refunds to fund the replacement.
    const pathCost = dry.results.reduce((sum, r) => sum + Math.max(0,r.cost), 0);
    const cost = (trackCost ?? 0) + pathCost;
    if (!world.snapshot.attendance?.noMoney && cost + COST_MARGIN > world.snapshot.cash) {
      rejected.minimum = Math.min(rejected.minimum, cost + COST_MARGIN);
      continue;
    }
    accepted.push({ site, rotation });
    const anchor = { x: site.x, y: site.y };
    const proposal = makeProposal(0, {
      summary: siteMessages.design({
        x: site.x,
        y: site.y,
        rotation,
        pathTiles: plan.exitTiles + plan.queueTiles,
        pathCost, trackCost,
        baseZ: plan.baseZ,
        elevated,
      }) + (change ? ` · reroute paths: build ${change.bypass.length}, remove ${change.remove.length} (included)` : ""),
      cost,
      plan,
      revision,
      replan: (g) => planTd6At(g, td6, rideItem, segmentsByType, pathStyle, anchor, rotation, !!change),
    });
    if (reserved) {
      contested.push(proposal);
    } else {
      // Keep four ordinary alternatives when available. Offer one useful
      // reroute in the last slot instead of expanding the SDK menu.
      if (change && unreserved.length === MAX_PROPOSALS) unreserved.pop();
      unreserved.push(proposal);
      if ((change || "kind" in td6) && unreserved.length >= MAX_PROPOSALS) break;
    }
  }
  return finalizeProposals(unreserved, contested);
}

async function proposePathExpansions(ctx: LiveContext, { grid, revision, catalog, reservedKeys }: ProposeRequest): Promise<SiteProposal[]> {
  const { pathStyle } = catalog;
  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  for (const { plan, from, toward } of planPathExpansions(grid, pathStyle)) {
    const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;
    const dry = await ctx.client.queryBatch(plan.steps.map((s) => bindStep(s, undefined)).filter(c => !pendingPlant(grid,c)));
    if (!dry.results.every((r) => r.ok)) continue;
    const cost = dry.results.reduce((sum, r) => sum + r.cost, 0);
    const sameExtension = (other: BuildPlan): boolean =>
      other.site.x === plan.site.x &&
      other.site.y === plan.site.y &&
      other.footprint.length === plan.footprint.length &&
      other.footprint.every((t, i) => t.x === plan.footprint[i].x && t.y === plan.footprint[i].y);
    const proposal = makeProposal(0, {
      summary: siteMessages.pathExtension({ tiles: plan.steps.length, from, toward, costTenths: cost }),
      cost,
      plan,
      revision,
      replan: (g) => {
        for (const candidate of planPathExpansions(g, pathStyle)) {
          if (sameExtension(candidate.plan)) return candidate.plan;
        }
        return null;
      },
    });
    if (reserved) {
      contested.push(proposal);
    } else {
      unreserved.push(proposal);
      if (unreserved.length >= MAX_PROPOSALS) break;
    }
  }
  return finalizeProposals(unreserved, contested);
}

/** Highlights every candidate and frames the ones near the best site. */
async function showProposals(ctx: LiveContext, proposals: SiteProposal[]): Promise<void> {
  if (proposals.length === 0) return;

  const seen = new Set<string>();
  const tiles: TileXY[] = [];
  for (const p of proposals) {
    for (const t of p.tiles) {
      const key = tileKey(t.x, t.y);
      if (!seen.has(key)) {
        seen.add(key);
        tiles.push(t);
      }
    }
  }
  await ctx.stage.setHighlight(tiles);

  const first = proposals[0].focus;
  const radius = FRAME_RADIUS_TILES * TILE_SIZE;
  const nearby = proposals.filter((p) => Math.abs(p.focus.x - first.x) + Math.abs(p.focus.y - first.y) <= radius);
  await ctx.stage.focus({
    x: Math.round(nearby.reduce((sum, p) => sum + p.focus.x, 0) / nearby.length),
    y: Math.round(nearby.reduce((sum, p) => sum + p.focus.y, 0) / nearby.length),
    z: first.z,
  });
}

function makeProposal(
  choice: number,
  p: { summary: string; cost: number; plan: BuildPlan; revision: number; replan: (grid: TileGrid) => BuildPlan | null },
): SiteProposal {
  const payload: BuildPlanPayload = { kind: "build_plan", plan: p.plan, revision: p.revision, replan: p.replan };
  return {
    choice,
    summary: p.plan.queueTiles && p.plan.kind !== "transport_ride"
      ? `${p.summary}, queue ${p.plan.queueTiles} tiles`
      : p.summary,
    cost: p.cost,
    focus: { x: tileToWorld(p.plan.site.x), y: tileToWorld(p.plan.site.y), z: p.plan.baseZ },
    tiles: p.plan.footprint,
    payload,
  };
}
