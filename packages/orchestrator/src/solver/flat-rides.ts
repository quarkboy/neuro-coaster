import {
  DIR_DELTAS,
  RideStatus,
  RideType,
  TrackElemType,
  reverseDir,
  tileKey,
  tileToWorld,
  type GuestHeatCell,
  type InventedRideInfo,
  type RideSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";
import { configureStep, type BuildPlan, type BuildStep } from "./build-plan.ts";
import { findCandidateSites, type CandidateSite, type RelativeTileOffset } from "./footprints.ts";
import {
  distancesToPaths,
  findPath,
  findQueue,
  pathToSimulatedSteps,
  type FootpathStyleConfig,
  type PlannedPathTile,
} from "./pathfinder.ts";
import { queuePenalty, queueTarget, rankQueueSites } from "./queue-length.ts";
import { hutDoorstep, hutStep, pathSteps } from "./track-steps.ts";

export interface FlatRideSpec {
  trackType: number;
  tileMask: RelativeTileOffset[];
  /** False for walk-up stalls and facilities, which have no entrance/exit huts. */
  needsEntranceExit: boolean;
  /** Default ticket/item price in tenths of a dollar. */
  defaultPrice: number;
  /**
   * Which sides of which footprint tiles take an entrance or exit, keyed by
   * `"dx,dy"` with one bit per direction from the tile out to the hut. Absent
   * when every outward side does. The game's entrance tool refuses any other
   * spot, even though the bare action would accept it.
   */
  hutSides?: Record<string, number>;
}

function rectMask(x0: number, x1: number, y0: number, y1: number): RelativeTileOffset[] {
  const mask: RelativeTileOffset[] = [];
  for (let dx = x0; dx <= x1; dx++) {
    for (let dy = y0; dy <= y1; dy++) {
      mask.push({ dx, dy });
    }
  }
  return mask;
}

const MASK_1X1 = rectMask(0, 0, 0, 0);
const MASK_2X2 = rectMask(0, 1, 0, 1);
const MASK_3X3_CENTERED = rectMask(-1, 1, -1, 1);
const MASK_4X4 = rectMask(0, 3, 0, 3);
const MASK_1X4_CENTERED = rectMask(-2, 1, 0, 0);
const MASK_1X5_CENTERED = rectMask(-2, 2, 0, 0);

const stall = (trackType: number, defaultPrice: number): FlatRideSpec => ({
  trackType,
  tileMask: MASK_1X1,
  needsEntranceExit: false,
  defaultPrice,
});
const ride = (
  trackType: number,
  tileMask: RelativeTileOffset[],
  defaultPrice: number,
  hutSides?: Record<string, number>,
): FlatRideSpec => ({
  trackType,
  tileMask,
  needsEntranceExit: true,
  defaultPrice,
  ...(hutSides ? { hutSides } : {}),
});

// Entrance connection sides of the long thin pieces (`TED.FlatRide.h`): the
// end tiles take no hut, and the swinging inverter ship only loads from one side.
const SIDE_SE = 1 << 1;
const SIDE_NW = 1 << 3;
const SIDES_1X5 = { "-1,0": SIDE_SE | SIDE_NW, "0,0": SIDE_SE | SIDE_NW, "1,0": SIDE_SE | SIDE_NW };
const SIDES_1X4_A = { "-1,0": SIDE_SE | SIDE_NW, "0,0": SIDE_SE | SIDE_NW };
const SIDES_1X4_B = { "-1,0": SIDE_SE, "0,0": SIDE_SE };

const T = TrackElemType;

export const FACILITY_RIDE_TYPES: ReadonlySet<number> = new Set([
  RideType.INFORMATION_KIOSK,
  RideType.TOILETS,
  RideType.CASH_MACHINE,
  RideType.FIRST_AID,
]);

export function isFacilityRideType(rideType: number): boolean {
  return FACILITY_RIDE_TYPES.has(rideType);
}

/**
 * Which flat-track piece and footprint each flat ride / stall type uses,
 * verified against `Ride.h`, `TrackElemType.h` and `TED.FlatRide.h`.
 */
export const FLAT_RIDE_SPECS: Record<number, FlatRideSpec> = {
  [RideType.FOOD_STALL]: stall(T.FLAT_TRACK_1X1_A, 15),
  [RideType.DRINK_STALL]: stall(T.FLAT_TRACK_1X1_A, 15),
  [RideType.SHOP]: stall(T.FLAT_TRACK_1X1_A, 25),
  [RideType.INFORMATION_KIOSK]: stall(T.FLAT_TRACK_1X1_B, 25),
  [RideType.TOILETS]: stall(T.FLAT_TRACK_1X1_A, 0),
  [RideType.CASH_MACHINE]: stall(T.FLAT_TRACK_1X1_A, 0),
  [RideType.FIRST_AID]: stall(T.FLAT_TRACK_1X1_A, 0),

  [RideType.SPIRAL_SLIDE]: ride(T.FLAT_TRACK_2X2, MASK_2X2, 15),
  [RideType.MOTION_SIMULATOR]: ride(T.FLAT_TRACK_2X2, MASK_2X2, 20),

  [RideType.MERRY_GO_ROUND]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 15),
  [RideType.CINEMA_3D]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 20),
  [RideType.TOP_SPIN]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 25),
  [RideType.SPACE_RINGS]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 15),
  [RideType.TWIST]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 20),
  [RideType.HAUNTED_HOUSE]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 15),
  [RideType.CIRCUS]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 15),
  [RideType.CROOKED_HOUSE]: ride(T.FLAT_TRACK_3X3, MASK_3X3_CENTERED, 15),

  [RideType.DODGEMS]: ride(T.FLAT_TRACK_4X4, MASK_4X4, 20),
  [RideType.FLYING_SAUCERS]: ride(T.FLAT_TRACK_4X4, MASK_4X4, 20),
  [RideType.ENTERPRISE]: ride(T.FLAT_TRACK_4X4, MASK_4X4, 25),

  [RideType.SWINGING_SHIP]: ride(T.FLAT_TRACK_1X5, MASK_1X5_CENTERED, 20, SIDES_1X5),
  [RideType.SWINGING_INVERTER_SHIP]: ride(T.FLAT_TRACK_1X4_B, MASK_1X4_CENTERED, 25, SIDES_1X4_B),
  [RideType.FERRIS_WHEEL]: ride(T.FLAT_TRACK_1X4_C, MASK_1X4_CENTERED, 15),
  [RideType.MAGIC_CARPET]: ride(T.FLAT_TRACK_1X4_A, MASK_1X4_CENTERED, 20, SIDES_1X4_A),
};

/** Maximum height a ride base or hut may sit above the land beneath it. */
const MAX_SUPPORT_HEIGHT = 64;

export interface HutSpot extends TileXY {
  /** Direction pointing from the hut tile into the ride. */
  direction: number;
}

export interface HutPair {
  entrance: HutSpot;
  exit: HutSpot;
}

/** Tiles a site needs to carry for planning; a `CandidateSite` satisfies it. */
export interface FlatRideSite extends TileXY {
  baseZ: number;
  nearestPathZ?: number;
  tiles: TileXY[];
}

/** Outcome of planning one flat ride or stall at one site (pure geometry, no actions yet). */
export interface FlatRidePlan {
  baseZ: number;
  /** Facing of a walk-up stall; unused for rides with huts. */
  stallDir: number;
  chosenPair: HutPair | null;
  planExit: PlannedPathTile[];
  planQueue: PlannedPathTile[];
}

/**
 * Perimeter tiles next to the footprint that can hold an entrance/exit hut,
 * paired up preferring huts that are not adjacent to each other.
 */
function findEntranceExitPairs(
  grid: TileGrid,
  footprint: TileXY[],
  baseZ: number,
  origin: TileXY,
  hutSides?: Record<string, number>,
): HutPair[] {
  const fpSet = new Set(footprint.map((t) => tileKey(t.x, t.y)));
  const spots: HutSpot[] = [];
  const seen = new Set<string>();

  for (const t of footprint) {
    for (const { dx, dy, dir } of DIR_DELTAS) {
      const nx = t.x + dx;
      const ny = t.y + dy;
      const key = tileKey(nx, ny);
      if (fpSet.has(key) || seen.has(key)) continue;
      if (hutSides && ((hutSides[`${t.x - origin.x},${t.y - origin.y}`] ?? 0) & (1 << dir)) === 0) continue;
      if (grid.hasWallBetween(t.x, t.y, dir) || grid.hasWallBetween(nx, ny, dir)) continue;
      if (!grid.isClearForDeck(nx, ny, true)) continue;
      const tile = grid.get(nx, ny);
      if (!tile || effectiveGroundZ(tile) > baseZ || baseZ - tile.surfaceZ > MAX_SUPPORT_HEIGHT) continue;
      seen.add(key);
      spots.push({ x: nx, y: ny, direction: reverseDir(dir) });
    }
  }

  const separated: HutPair[] = [];
  const adjacent: HutPair[] = [];
  for (let i = 0; i < spots.length; i++) {
    for (let j = 0; j < spots.length; j++) {
      if (i === j) continue;
      const dist = Math.abs(spots[i].x - spots[j].x) + Math.abs(spots[i].y - spots[j].y);
      (dist >= 2 ? separated : adjacent).push({ entrance: spots[i], exit: spots[j] });
    }
  }
  // Put the entrance back from the midway and the exit close to it.
  const distances = distancesToPaths(grid);
  function distance(spot: HutSpot): number {
    const p = hutDoorstep({ ...spot, z: baseZ });
    const d = distances[p.y * grid.width + p.x] ?? -1;
    return d < 0 ? 100 : d;
  }
  function cost(pair: HutPair): number {
    const d = distance(pair.entrance);
    return (d < 2 ? 10 : d) + distance(pair.exit);
  }
  return [...separated, ...adjacent].sort((a, b) => cost(a) - cost(b)).slice(0, 24);
}

function blockedSet(...groups: TileXY[][]): Set<string> {
  const s = new Set<string>();
  for (const g of groups) {
    for (const t of g) s.add(tileKey(t.x, t.y));
  }
  return s;
}

/**
 * Plans a flat ride (base height, hut pair, exit path, queue) or a walk-up
 * stall (facing, connector path) at `site`. Returns null when the site cannot
 * be connected to the path network.
 */
export function planFlatRideOrStallAtSite(
  grid: TileGrid,
  site: FlatRideSite,
  item: { rideType: number },
  preferredBaseZ?: number,
): FlatRidePlan | null {
  const spec = FLAT_RIDE_SPECS[item.rideType];
  if (!spec) return null;

  let minGroundZ = site.baseZ;
  let maxEffGroundZ = site.baseZ;
  for (const t of site.tiles) {
    const tile = grid.get(t.x, t.y);
    if (!tile || !grid.isClearForDeck(t.x, t.y)) return null;
    if (tile.surfaceZ < minGroundZ) minGroundZ = tile.surfaceZ;
    const eff = effectiveGroundZ(tile);
    if (eff > maxEffGroundZ) maxEffGroundZ = eff;
  }

  const candidateZs: number[] = [];
  if (maxEffGroundZ - minGroundZ <= MAX_SUPPORT_HEIGHT) {
    candidateZs.push(maxEffGroundZ);
  }
  const nearZ = site.nearestPathZ;
  if (
    nearZ !== undefined &&
    nearZ > maxEffGroundZ &&
    nearZ <= maxEffGroundZ + 48 &&
    nearZ - minGroundZ <= MAX_SUPPORT_HEIGHT
  ) {
    candidateZs.push(nearZ);
  }
  const stepUpZ = maxEffGroundZ + 16;
  if (stepUpZ - minGroundZ <= MAX_SUPPORT_HEIGHT) {
    candidateZs.push(stepUpZ);
  }

  const zLevels = [...new Set(candidateZs)].sort((a, b) => a - b);
  if (preferredBaseZ !== undefined) {
    const idx = zLevels.indexOf(preferredBaseZ);
    if (idx > 0) {
      zLevels.splice(idx, 1);
      zLevels.unshift(preferredBaseZ);
    }
  }

  const reachable = spec.needsEntranceExit
    ? null
    : new Set(grid.getReachablePathTiles().map((p) => tileKey(p.x, p.y)));

  for (const z of zLevels) {
    if (site.tiles.some(p => {
      const tile = grid.get(p.x, p.y)!;
      return tile.waterHeight ? !grid.isZRangeFree(p.x, p.y, z, z + 32) : !grid.permits(tile, z, z + 32);
    })) continue;
    if (!spec.needsEntranceExit) {
      const stallPlan = planStallFacing(grid, site, z, reachable!);
      if (stallPlan) return stallPlan;
      continue;
    }

    const target = queueTarget(item.rideType);
    let best: FlatRidePlan | null = null;
    let viable = 0;
    let bestPenalty = Infinity;
    for (const pair of findEntranceExitPairs(grid, site.tiles, z, site, spec.hutSides)) {
      if ([pair.entrance, pair.exit].some(p => !grid.permits(grid.get(p.x, p.y)!, z, z + 56))) continue;
      const qStart = hutDoorstep({ ...pair.entrance, z });
      const eStart = hutDoorstep({ ...pair.exit, z });

      const exitPath = findPath(grid, eStart, [], {
        isQueue: false,
        connectToAnyExistingPath: true,
        blockedTiles: blockedSet(site.tiles, [pair.entrance, pair.exit, qStart]),
        maxIterations: 1500,
      });
      if (!exitPath) continue;

      const gridAfterExit = grid.withSimulatedPaths(pathToSimulatedSteps(exitPath));
      const queue = findQueue(gridAfterExit, qStart, target, {
        blockedTiles: blockedSet(site.tiles, [pair.entrance, pair.exit]),
        maxIterations: 1500,
      });
      if (!queue) continue;

      const penalty = queuePenalty(queue.length, target) + exitPath.length;
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = { baseZ: z, stallDir: 0, chosenPair: pair, planExit: exitPath, planQueue: queue };
      }
      viable++;
      if (queue.length >= target || viable >= 5) break;
    }
    if (best) return best;
  }

  return null;
}

function planStallFacing(
  grid: TileGrid,
  site: TileXY,
  z: number,
  reachable: Set<string>,
): FlatRidePlan | null {
  // Prefer facing an existing flat, reachable path at the same height.
  for (const { dx, dy, dir } of DIR_DELTAS) {
    const p = grid.get(site.x + dx, site.y + dy);
    if (
      p &&
      p.hasPath &&
      !p.pathIsQueue &&
      p.pathSlopeDir === null &&
      p.pathZ === z &&
      reachable.has(tileKey(p.x, p.y)) &&
      !grid.hasWallBetween(site.x, site.y, dir)
    ) {
      return { baseZ: z, stallDir: dir, chosenPair: null, planExit: [], planQueue: [] };
    }
  }

  // Otherwise lay a connector from the stall front to the network.
  const blocked = new Set<string>([tileKey(site.x, site.y)]);
  for (const { dx, dy, dir } of DIR_DELTAS) {
    if (grid.hasWallBetween(site.x, site.y, dir)) continue;
    const path = findPath(grid, { x: site.x + dx, y: site.y + dy, z, fromDir: dir }, [], {
      isQueue: false,
      connectToAnyExistingPath: true,
      blockedTiles: blocked,
      requireFlatStart: true,
      maxIterations: 800,
    });
    if (path) {
      return { baseZ: z, stallDir: dir, chosenPair: null, planExit: path, planQueue: [] };
    }
  }
  return null;
}

/** Turns a site plan into the ordered actions that build, price and open the attraction. */
export function flatRideBuildPlan(
  site: FlatRideSite,
  item: InventedRideInfo,
  plan: FlatRidePlan,
  pathStyle: FootpathStyleConfig,
): BuildPlan {
  const spec = FLAT_RIDE_SPECS[item.rideType];
  if (!spec) {
    throw new Error(`No flat ride spec for rideType ${item.rideType}`);
  }
  const steps: BuildStep[] = [
    {
      kind: "track",
      tile: { x: site.x, y: site.y },
      z: plan.baseZ,
      call: {
        action: "trackplace",
        args: {
          x: tileToWorld(site.x),
          y: tileToWorld(site.y),
          z: plan.baseZ,
          direction: spec.needsEntranceExit ? 0 : plan.stallDir,
          trackType: spec.trackType,
          rideType: item.rideType,
          brakeSpeed: 0,
          colour: 0,
          seatRotation: 0,
          trackPlaceFlags: 0,
          isFromTrackDesign: false,
        },
      },
      usesRide: true,
    },
  ];
  const huts: TileXY[] = [];
  if (plan.chosenPair) {
    // Huts sit at the ride's own height, which is what the cursor has to aim at.
    const { entrance, exit } = plan.chosenPair;
    steps.push(hutStep({ ...entrance, z: plan.baseZ }, 0, false), hutStep({ ...exit, z: plan.baseZ }, 0, true));
    huts.push(plan.chosenPair.entrance, plan.chosenPair.exit);
  }
  steps.push(...pathSteps(plan.planExit, pathStyle), ...pathSteps(plan.planQueue, pathStyle));
  steps.push(
    configureStep("ridesetprice", { price: spec.defaultPrice, isPrimaryPrice: true }),
    { kind: "open", call: { action: "ridesetstatus", args: { status: RideStatus.OPEN } }, usesRide: true },
  );

  return {
    kind: spec.needsEntranceExit ? "flat_ride" : "stall",
    label: item.name,
    site: { x: site.x, y: site.y },
    rotation: 0,
    baseZ: plan.baseZ,
    footprint: [
      ...site.tiles,
      ...huts,
      ...plan.planExit.map((p) => ({ x: p.x, y: p.y })),
      ...plan.planQueue.map((p) => ({ x: p.x, y: p.y })),
    ],
    ride: { rideType: item.rideType, rideObject: item.objectIndex },
    steps,
    queueTiles: plan.planQueue.length,
    exitTiles: plan.planExit.length,
  };
}

export interface SiteSearchContext {
  existingRides?: RideSummary[];
  heatCells?: GuestHeatCell[];
}

export interface PlannedFlatSite {
  site: CandidateSite;
  plan: BuildPlan;
  /** True when the ride sits above the natural ground (sloped or stepped-up site). */
  elevated: boolean;
}

/**
 * Lazily yields buildable sites for a flat ride or stall, best first: flat
 * ground near paths, then sloped ground where the ride can stand on supports.
 */
export function* planFlatRideSites(
  grid: TileGrid,
  item: InventedRideInfo,
  pathStyle: FootpathStyleConfig,
  ctx: SiteSearchContext = {},
): Generator<PlannedFlatSite> {
  const sites = unrankedFlatRideSites(grid, item, pathStyle, ctx);
  if (!FLAT_RIDE_SPECS[item.rideType]?.needsEntranceExit) return yield* sites;
  yield* rankQueueSites(sites, queueTarget(item.rideType));
}

function* unrankedFlatRideSites(
  grid: TileGrid,
  item: InventedRideInfo,
  pathStyle: FootpathStyleConfig,
  ctx: SiteSearchContext = {},
): Generator<PlannedFlatSite> {
  const spec = FLAT_RIDE_SPECS[item.rideType];
  if (!spec) return;

  const common = {
    tileMask: spec.tileMask,
    allowDeck: true,
    maxRelief: MAX_SUPPORT_HEIGHT,
    existingRides: ctx.existingRides,
    rideType: item.rideType,
    heatCells: ctx.heatCells,
    limit: 16,
    minSpacing: spec.needsEntranceExit ? 4 : 2,
  };
  const seen = new Set<string>();
  const passes: Array<{ flat: boolean; sites: () => CandidateSite[] }> = [
    {
      flat: true,
      sites: () =>
        findCandidateSites(grid, {
          ...common,
          maxPathDistance: spec.needsEntranceExit ? 12 : 6,
          requireFlat: true,
        }),
    },
    {
      flat: false,
      sites: () =>
        findCandidateSites(grid, {
          ...common,
          maxPathDistance: spec.needsEntranceExit ? 14 : 8,
          requireFlat: false,
        }),
    },
  ];

  for (const pass of passes) {
    for (const site of pass.sites()) {
      const key = tileKey(site.x, site.y);
      if (seen.has(key)) continue;
      seen.add(key);
      const sitePlan = planFlatRideOrStallAtSite(grid, site, item);
      if (!sitePlan) continue;
      yield {
        site,
        plan: flatRideBuildPlan(site, item, sitePlan, pathStyle),
        elevated: !pass.flat || sitePlan.baseZ > site.baseZ,
      };
    }
  }
}

/**
 * Re-plans at one specific site against the current grid (used when the map
 * changed between proposing a site and committing it). Null if the footprint
 * is no longer free or can no longer be connected.
 */
export function planFlatRideAt(
  grid: TileGrid,
  item: InventedRideInfo,
  pathStyle: FootpathStyleConfig,
  site: FlatRideSite,
  preferredBaseZ?: number,
): BuildPlan | null {
  const sitePlan = planFlatRideOrStallAtSite(grid, site, item, preferredBaseZ);
  return sitePlan ? flatRideBuildPlan(site, item, sitePlan, pathStyle) : null;
}
