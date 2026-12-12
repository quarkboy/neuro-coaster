import {
  RideMode,
  TILE_SIZE,
  TrackElemType,
  manhattan,
  tileKey,
  tileToWorld,
  type EngineActionCall,
  type InventedRideInfo,
  type TileXY,
} from "@neuro-coaster/protocol";
import {
  computePieceTimeline,
  describeStationSite,
  isCustomCoasterEligible,
  orderRideTrackPieces,
  planCustomCoasterStationSites,
  planSyncedParallelStationSites,
  type CustomCoasterStationSite,
  type SyncPartnerInfo,
} from "../../coaster/index.ts";
import { bindStep, type BuildPlan } from "../../solver/build-plan.ts";
import { FLAT_RIDE_SPECS, isFacilityRideType, planFlatRideAt, planFlatRideSites } from "../../solver/flat-rides.ts";
import { planPathExpansions } from "../../solver/path-expansion.ts";
import { pathSteps } from "../../solver/track-steps.ts";
import { matchTd6ToInventedRide, planTd6At, planTd6Sites } from "../../solver/td6-placement.ts";
import { designHelp, designRide } from "../../solver/ride-design.ts";
import { customRideLayouts } from "../../solver/custom-rides.ts";
import type { TrackDesign } from "../../solver/td6-placement.ts";
import type { ParsedTd6 } from "../../solver/td6.ts";
import { isPointToPointTransport, planTransportRideRoutes, planTransportRouteAt } from "../../coaster/transport.ts";
import type { TrackHead } from "../../solver/track-walker.ts";
import type { TileGrid } from "../../world/tile-grid.ts";
import type { SiteProposal } from "../engine.ts";
import type { BuildMenuOption } from "../presenter.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import type { BuildCategory } from "../schemas.ts";
import type { StaticCatalog } from "./catalog.ts";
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
export type ProposalPayload = BuildPlanPayload | CoasterStationPayload;

export interface BuildPlanPayload {
  kind: "build_plan";
  interactive?: InventedRideInfo;
  plan: BuildPlan;
  /** World-model revision the plan was made against. */
  revision: number;
  /** Plans the same build at the same site on a newer grid; null if it no longer fits. */
  replan: (grid: TileGrid) => BuildPlan | null;
}

export interface CoasterStationPayload {
  kind: "custom_coaster_station";
  stationSite: CustomCoasterStationSite;
  /** World-model revision the site was found against. */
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
  grid: TileGrid;
  /** World-model revision of `grid`. */
  revision: number;
  catalog: StaticCatalog;
  world: DirectorWorldView;
  /** The catalog entry Neuro picked; null for categories without a catalog. */
  option: BuildMenuOption | null;
  syncWithRideId?: number;
  reservedKeys: ReadonlySet<string>;
}

interface ProposeResult {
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

function siteSearch(world: DirectorWorldView): SiteSearch {
  return { existingRides: world.rides, heatCells: world.guests.heatCells };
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

    async propose(_ctx, { grid, revision, catalog, world, option, reservedKeys }) {
      const item = option?.rideItem;
      if (!item) return NO_ITEM;
      const unreserved: SiteProposal[] = [];
      const contested: SiteProposal[] = [];
      for (const { site, plan, elevated } of planFlatRideSites(grid, item, catalog.pathStyle, siteSearch(world))) {
        const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
        if (reserved && contested.length >= MAX_PROPOSALS) continue;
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
      const { td6Designs } = await ctx.catalog.load();
      const byType = new Map<number, Array<{ td6: ParsedTd6; ride: InventedRideInfo }>>();
      for (const td6 of td6Designs) {
        const ride = matchTd6ToInventedRide(td6, world.research.inventedRides);
        if (!ride) continue;
        const group = byType.get(ride.rideType) ?? [];
        group.push({ td6, ride });
        byType.set(ride.rideType, group);
      }
      const queues = [...byType.values()].map((group) =>
        group.sort((a, b) => a.td6.trackElements.length - b.td6.trackElements.length),
      );
      const ordered: Array<{ td6: ParsedTd6; ride: InventedRideInfo }> = [];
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
      return ordered.map(({ td6, ride }, i) => ({
        number: i + 1,
        label: siteMessages.designOption({
          name: td6.name,
          rideName: ride.name,
          sizeX: td6.spaceRequiredX,
          sizeY: td6.spaceRequiredY,
          excitement: td6.excitement,
        }),
        rideItem: ride,
        td6Name: td6.name,
      }));
    },
    async propose(ctx, req) {
      const { option, catalog } = req;
      if (!option?.rideItem) return NO_ITEM;
      const td6 = catalog.td6Designs.find((d) => d.name === option.td6Name);
      if (!td6) return { itemName: option.label, proposals: [] };
      return { itemName: td6.name, proposals: await proposeTd6Sites(ctx, td6, option.rideItem, req) };
    },
  },

  custom_coaster: {
    async list(ctx, world) {
      const caps = await ctx.client.coasterCapabilities();
      if (!caps.available) return [];
      const options: BuildMenuOption[] = [];
      for (const ride of world.research.inventedRides) {
        if (ride.category !== "rollercoaster") continue;
        const spec = await ctx.catalog.coasterSpec(ride.rideType, ride.objectIndex);
        if (!spec || !isCustomCoasterEligible(spec)) continue;
        options.push({
          number: options.length + 1,
          label: siteMessages.coasterOption({
            rideName: ride.name,
            maxHeightFt: Math.round(spec.maxHeight * 5),
            loops: spec.flags.verticalLoop,
          }),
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
  return PROPOSERS[category].list(ctx, world);
}

/** Finds sites for the chosen item and shows them on stage. */
export async function proposeSites(
  ctx: LiveContext,
  category: BuildCategory,
  option: BuildMenuOption | null,
  world: DirectorWorldView,
  opts: { syncWithRideId?: number } = {},
): Promise<ProposeResult> {
  const [catalog, grid, reservationsRes] = await Promise.all([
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
  const result = await PROPOSERS[category].propose(ctx, {
    grid,
    revision,
    catalog,
    world,
    option,
    syncWithRideId: opts.syncWithRideId,
    reservedKeys,
  });
  await showProposals(ctx, result.proposals);
  return result;
}

/**
 * True when the game accepts every footpath in `calls` as things stand. The
 * connecting paths are the part of a plan most likely to disagree with the
 * engine, so they are checked before a site is offered.
 */
async function pathsAccepted(ctx: LiveContext, calls: EngineActionCall[]): Promise<boolean> {
  if (calls.length === 0) return true;
  const dry = await ctx.client.queryBatch(calls);
  return dry.results.every((r) => r.ok);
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
    if (!(await pathsAccepted(ctx, footpathCalls(route.plan)))) continue;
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
  const timeline = sim?.ok ? computePieceTimeline(ordered.ordered, sim, catalog.segmentsByType) : [];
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
    if (!(await pathsAccepted(ctx, pathCalls))) continue;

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
  { grid, revision, catalog, world, reservedKeys }: ProposeRequest,
): Promise<SiteProposal[]> {
  const { segmentsByType, pathStyle } = catalog;
  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  const accepted: Array<{ site: TileXY; rotation: number }> = [];
  const sites = planTd6Sites(grid, td6, rideItem, segmentsByType, pathStyle, siteSearch(world));

  for (const { site, rotation, plan, elevated } of sites) {
    const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;
    const tooClose = accepted.some(
      (a) => a.rotation === rotation && manhattan(a.site, site) < MIN_COASTER_PROPOSAL_SPACING,
    );
    if (tooClose) continue;
    const calls = footpathCalls(plan);
    const dry = await ctx.client.queryBatch(calls);
    if (dry.results.length !== calls.length || !dry.results.every((r) => r.ok)) continue;

    accepted.push({ site, rotation });
    const anchor = { x: site.x, y: site.y };
    const proposal = makeProposal(0, {
      summary: siteMessages.design({
        x: site.x,
        y: site.y,
        rotation,
        pathTiles: plan.exitTiles + plan.queueTiles,
        pathCost: dry.results.reduce((sum, r) => sum + r.cost, 0),
        baseZ: plan.baseZ,
        elevated,
      }),
      cost: 0,
      plan,
      revision,
      replan: (g) => planTd6At(g, td6, rideItem, segmentsByType, pathStyle, anchor, rotation),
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

async function proposePathExpansions(ctx: LiveContext, { grid, revision, catalog, reservedKeys }: ProposeRequest): Promise<SiteProposal[]> {
  const { pathStyle } = catalog;
  const unreserved: SiteProposal[] = [];
  const contested: SiteProposal[] = [];
  for (const { plan, from, toward } of planPathExpansions(grid, pathStyle)) {
    const reserved = overlapsReservedTiles(plan.footprint, reservedKeys);
    if (reserved && contested.length >= MAX_PROPOSALS) continue;
    const dry = await ctx.client.queryBatch(plan.steps.map((s) => bindStep(s, undefined)));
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
