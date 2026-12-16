import { TRANSPORT_QUEUE, queuePenalty } from "../solver/queue-length.ts";
import {
  RideMode,
  RideStatus,
  dirDelta,
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type InventedRideInfo,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { addOccupiedSpans, buildOccupiedSpans, maxTrackHeightZ } from "./catalog.ts";
import { findReturnToStationPath } from "./router.ts";
import {
  CUSTOM_STATION_TYPES,
  clearStationGround,
  findHutGround,
  hutClearanceSpans,
  hutPairAt,
  lowestHutStationZ,
  routeStationPaths,
  stationPiecesAt,
  stationStillFits,
  stationCell,
  trackDeckFits,
  type HutLayout,
  type StationHutSpec,
} from "./station-sites.ts";
import type { SiteSearchContext } from "../solver/flat-rides.ts";
import type { BuildPlan, BuildStep } from "../solver/build-plan.ts";
import { pathToSimulatedSteps, type FootpathStyleConfig } from "../solver/pathfinder.ts";
import { hutStep, pathSteps, trackPlaceStep } from "../solver/track-steps.ts";
import { walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";

/** Nominal low fare ($0.50 = 5 tenths) so guests use transport rides to redistribute across zones. */
export const TRANSPORT_DEFAULT_PRICE_TENTHS = 5;

const TRANSPORT_Z_OFFSETS = [32, 16, 0, 48] as const;

/** One planned station of a transport route: its track, huts and where it sits. */
export interface TransportStationCandidate {
  origin: TrackHead;
  end: TrackHead;
  stationTiles: TileXY[];
  stationPieceTiles: PieceTile[];
  stationPieces: CoasterSimPieceInput[];
  entrance: StationHutSpec;
  exit: StationHutSpec;
  nearestPathDist: number;
  trafficScore: number;
  queuePenalty?: number;
}

export interface TransportRouteProposal {
  plan: BuildPlan;
  summary: string;
  station1: TileXY;
  station2: TileXY;
  totalPieces: number;
  elevated: boolean;
  /** The two stations the route joins, for replanning the same route later. */
  stations: readonly [TransportStationCandidate, TransportStationCandidate];
}

const HUT_LAYOUTS: readonly HutLayout[] = [
  { entrance: { stationIdx: 0, sideOffset: 3 }, exit: { stationIdx: 3, sideOffset: 3 } },
  { entrance: { stationIdx: 0, sideOffset: 1 }, exit: { stationIdx: 3, sideOffset: 1 } },
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 3 } },
  { entrance: { stationIdx: 1, sideOffset: 1 }, exit: { stationIdx: 2, sideOffset: 1 } },
  { entrance: { stationIdx: 1, sideOffset: 3 }, exit: { stationIdx: 2, sideOffset: 1 } },
];

function findStationCandidates(
  grid: TileGrid,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  ctx: SiteSearchContext,
): TransportStationCandidate[] {
  const reachablePaths = grid.getReachablePathTiles();
  if (reachablePaths.length === 0) return [];

  const bounds = grid.getOwnedBounds();
  if (!bounds) return [];

  const heatScores = new Map<string, number>();
  for (const hc of ctx.heatCells ?? []) {
    heatScores.set(`${hc.cellX},${hc.cellY}`, hc.count);
  }

  const relStations = [0, 1, 2, 3].map((dir) =>
    walkTrack(CUSTOM_STATION_TYPES, segmentsByType, { x: 0, y: 0, z: 0, direction: dir }),
  );

  // Stage 1: pure geometric scan (no path A* inside the grid loop).
  interface GeomStationCandidate {
    origin: TrackHead;
    end: TrackHead;
    stationTiles: TileXY[];
    stationPieceTiles: PieceTile[];
    stationPieces: CoasterSimPieceInput[];
    hutOptions: Array<{ entrance: StationHutSpec; exit: StationHutSpec }>;
    nearestPathDist: number;
    trafficScore: number;
  }

  const geomCandidates: GeomStationCandidate[] = [];

  for (let y = bounds.minY + 1; y <= bounds.maxY - 1; y += 3) {
    for (let x = bounds.minX + 1; x <= bounds.maxX - 1; x += 3) {
      const anchor = grid.get(x, y);
      if (!stationCell(anchor)) continue;

      // Leave room for both legs of a rail loop off the shoreline. Low
      // decks preserve support headroom for the return trip over deep water.
      const waterLoop = anchor.waterHeight > 0 && !isPointToPointTransport(spec);
      let nearestPathDist = Infinity;
      for (const p of reachablePaths) {
        const d = manhattan({ x, y }, p);
        if (d < nearestPathDist) nearestPathDist = d;
      }
      if (nearestPathDist < 1 || nearestPathDist > 12) continue;

      for (let dir = 0; dir < 4; dir++) {
        const rel = relStations[dir];
        if (!rel) continue;

        const fwd = dirDelta(dir);
        const station = clearStationGround(grid, rel.pieces, { x, y });
        if (!station) continue;
        const { stationTiles, maxGroundZ } = station;

        const ahead = grid.get(stationTiles[3]!.x + fwd.dx, stationTiles[3]!.y + fwd.dy);
        const behind = grid.get(stationTiles[0]!.x - fwd.dx, stationTiles[0]!.y - fwd.dy);
        if (!ahead || ahead.isParkEntrance || !behind || behind.isParkEntrance) {
          continue;
        }

        for (const layout of HUT_LAYOUTS) {
          const ground = findHutGround(grid, stationTiles, dir, layout);
          if (!ground) continue;
          const baseZ = lowestHutStationZ(maxGroundZ, ground);

          let huts: { entrance: StationHutSpec; exit: StationHutSpec } | null = null;
          for (const zOff of waterLoop ? [0, 16, 32, 48] : TRANSPORT_Z_OFFSETS) {
            const z = baseZ + zOff;
            // The track has to be able to leave both ends of the station at this height.
            if (
              effectiveGroundZ(ahead) > z ||
              effectiveGroundZ(behind) > z ||
              !grid.isZRangeFree(ahead.x, ahead.y, z, z + 32) ||
              !grid.isZRangeFree(behind.x, behind.y, z, z + 32)
            ) {
              continue;
            }
            if (!stationTiles.every(t => trackDeckFits(grid, t, z, spec))) continue;
            huts = hutPairAt(grid, ground, z);
            if (huts) break;
          }
          if (!huts) continue;

          const origin: TrackHead = { x: tileToWorld(x), y: tileToWorld(y), z: huts.entrance.z, direction: dir };
          const walked = walkTrack(CUSTOM_STATION_TYPES, segmentsByType, origin);
          if (!walked) continue;

          const cellKey = `${Math.floor(x / 8)},${Math.floor(y / 8)}`;
          geomCandidates.push({
            origin,
            end: walked.end,
            stationTiles,
            stationPieceTiles: walked.pieces.flatMap((wp) => wp.tiles),
            stationPieces: stationPiecesAt(origin, segmentsByType)!,
            hutOptions: [huts],
            nearestPathDist,
            trafficScore: (heatScores.get(cellKey) ?? 0) - nearestPathDist * 2 + (waterLoop ? 10 : 0),
          });
          break;
        }
      }
    }
  }

  geomCandidates.sort((a, b) => b.trafficScore - a.trafficScore);

  // Stage 2: enforce sector diversity first so stations cover distinct park areas cleanly.
  const candidates: TransportStationCandidate[] = [];
  const thinnedGeom: GeomStationCandidate[] = [];
  const seenSectors = new Set<string>();
  const addIfSpaced = (c: GeomStationCandidate): boolean => {
    const cx = worldToTile(c.origin.x);
    const cy = worldToTile(c.origin.y);
    if (thinnedGeom.some((t) => manhattan({ x: cx, y: cy }, { x: worldToTile(t.origin.x), y: worldToTile(t.origin.y) }) < 8)) {
      return false;
    }
    thinnedGeom.push(c);
    return true;
  };
  // Pass 1: one best site per 16x16 sector
  for (const c of geomCandidates) {
    const secKey = `${Math.floor(worldToTile(c.origin.x) / 16)},${Math.floor(worldToTile(c.origin.y) / 16)}`;
    if (seenSectors.has(secKey)) continue;
    if (addIfSpaced(c)) seenSectors.add(secKey);
  }
  // Pass 2: fill remaining slots up to 18
  for (const c of geomCandidates) {
    if (thinnedGeom.length >= 18) break;
    addIfSpaced(c);
  }

  for (const c of thinnedGeom) {
    const hut = c.hutOptions[0]!;
    const paths = routeStationPaths(grid, c.origin, c.stationPieces, segmentsByType,
      hut.entrance, hut.exit, undefined, { queueTarget: TRANSPORT_QUEUE });
    if (!paths) continue;
    candidates.push({
      origin: c.origin,
      end: c.end,
      stationTiles: c.stationTiles,
      stationPieceTiles: c.stationPieceTiles,
      stationPieces: c.stationPieces,
      entrance: hut.entrance,
      exit: hut.exit,
      nearestPathDist: c.nearestPathDist,
      trafficScore: c.trafficScore,
      queuePenalty: queuePenalty(paths.queue.length, TRANSPORT_QUEUE),
    });
    if (candidates.length >= 10) break;
  }

  return candidates;
}

/** True for shuttle/point-to-point transport rides such as Chairlift (`stationToStation` mode only). */
export function isPointToPointTransport(spec: CoasterRideSpec): boolean {
  return !spec.modes.includes(RideMode.CONTINUOUS_CIRCUIT) && spec.modes.includes(RideMode.STATION_TO_STATION);
}

/** Routes a closed loop or point-to-point route between two fixed stations, with their huts and paths. */
function routeTransportLoop(
  grid: TileGrid,
  rideItem: InventedRideInfo,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  s1: TransportStationCandidate,
  s2: TransportStationCandidate,
): TransportRouteProposal | null {
  const maxZ = maxTrackHeightZ(spec);
  const pointToPoint = isPointToPointTransport(spec);
  const dist = manhattan(
    { x: worldToTile(s1.origin.x), y: worldToTile(s1.origin.y) },
    { x: worldToTile(s2.origin.x), y: worldToTile(s2.origin.y) },
  );

  const occ1 = buildOccupiedSpans([
    ...s1.stationPieceTiles,
    ...s2.stationPieceTiles,
    ...hutClearanceSpans(s1.entrance, s1.exit, s2.entrance, s2.exit),
  ]);

  const legA = findReturnToStationPath(grid, s1.end, s2.origin, spec, segmentsByType, occ1, {
    maxNodes: 3500,
    allowChainClimb: true,
    brakeRunTiles: 0,
    maxHeightAboveGroundZ: maxZ,
  });
  if (!legA.found) return null;

  let fullPieces: CoasterSimPieceInput[];
  if (pointToPoint) {
    fullPieces = [...s1.stationPieces, ...legA.pieces, ...s2.stationPieces];
  } else {
    addOccupiedSpans(occ1, legA.tiles);
    const legB = findReturnToStationPath(grid, s2.end, s1.origin, spec, segmentsByType, occ1, {
      maxNodes: 3500,
      allowChainClimb: true,
      brakeRunTiles: 0,
      maxHeightAboveGroundZ: maxZ,
    });
    if (!legB.found) return null;
    fullPieces = [...s1.stationPieces, ...legA.pieces, ...s2.stationPieces, ...legB.pieces];
  }

  // Re-route paths with the complete loop's track spans blocked
  const fullWalk = walkTrack(
    fullPieces.map((p) => p.type),
    segmentsByType,
    s1.origin,
  );
  if (!fullWalk) return null;

  // Both stations exist before the paths are built. Keep each approach
  // clear of the other station's huts, even when a queue doubles back.
  const huts = [s1.entrance, s1.exit, s2.entrance, s2.exit].map(h => tileKey(h.x, h.y));
  const p1 = routeStationPaths(grid, s1.origin, fullPieces, segmentsByType,
    s1.entrance, s1.exit, huts, { queueTarget: TRANSPORT_QUEUE });
  if (!p1) return null;
  const gridAfter1 = grid
    .withSimulatedPaths(pathToSimulatedSteps(p1.exitPath))
    .withSimulatedPaths(pathToSimulatedSteps(p1.queue));
  const p2 = routeStationPaths(gridAfter1, s1.origin, fullPieces, segmentsByType,
    s2.entrance, s2.exit, huts, { queueTarget: TRANSPORT_QUEUE });
  if (!p2) return null;

  const steps: BuildStep[] = [
    // The router marks climbs as chain lifts; a powered transport ride has none.
    ...fullPieces.map((pc) => trackPlaceStep({ ...pc, hasChain: false, seatRotation: undefined }, rideItem.rideType)),
    hutStep(s1.entrance, 0, false),
    hutStep(s1.exit, 0, true),
    hutStep(s2.entrance, 1, false),
    hutStep(s2.exit, 1, true),
    ...pathSteps(p1.exitPath, pathStyle),
    ...pathSteps(p1.queue, pathStyle),
    ...pathSteps(p2.exitPath, pathStyle),
    ...pathSteps(p2.queue, pathStyle),
    { kind: "configure", call: { action: "ridesetname", args: { name: rideItem.name } }, usesRide: true },
    {
      kind: "configure",
      call: { action: "ridesetprice", args: { price: TRANSPORT_DEFAULT_PRICE_TENTHS, isPrimaryPrice: true } },
      usesRide: true,
    },
    { kind: "open", call: { action: "ridesetstatus", args: { status: RideStatus.OPEN } }, usesRide: true },
  ];

  const footprintSet = new Set<string>();
  const footprint: TileXY[] = [];
  const addTile = (tx: number, ty: number): void => {
    const k = tileKey(tx, ty);
    if (!footprintSet.has(k)) {
      footprintSet.add(k);
      footprint.push({ x: tx, y: ty });
    }
  };
  for (const wp of fullWalk.pieces) {
    for (const t of wp.tiles) addTile(t.x, t.y);
  }
  for (const t of [s1.entrance, s1.exit, s2.entrance, s2.exit, ...p1.exitPath, ...p1.queue, ...p2.exitPath, ...p2.queue]) {
    addTile(t.x, t.y);
  }

  const s1Tile = { x: worldToTile(s1.origin.x), y: worldToTile(s1.origin.y) };
  const s2Tile = { x: worldToTile(s2.origin.x), y: worldToTile(s2.origin.y) };
  const surf1 = grid.get(s1Tile.x, s1Tile.y)?.surfaceZ ?? s1.origin.z;
  const elevated = s1.origin.z > surf1;

  const plan: BuildPlan = {
    kind: "transport_ride",
    label: rideItem.name,
    site: s1Tile,
    rotation: s1.origin.direction,
    baseZ: s1.origin.z,
    footprint,
    ride: { rideType: rideItem.rideType, rideObject: rideItem.objectIndex },
    steps,
    queueTiles: p1.queue.length + p2.queue.length,
    exitTiles: p1.exitPath.length + p2.exitPath.length,
  };

  return {
    plan,
    summary: `${pointToPoint ? "2-station point-to-point route" : "2-station route"} (${s1Tile.x},${s1Tile.y}) <-> (${s2Tile.x},${s2Tile.y}) (${dist} tiles apart, ${fullPieces.length} track pcs, Z=${s1.origin.z}), queues ${p1.queue.length} and ${p2.queue.length} tiles`,
    station1: s1Tile,
    station2: s2Tile,
    totalPieces: fullPieces.length,
    elevated,
    stations: [s1, s2],
  };
}

/**
 * Plans the same route on a newer grid: both stations and their huts stay
 * exactly where they were proposed, and the track between them and the
 * connecting paths are routed again. Null when either station no longer fits
 * or the loop can no longer be closed.
 */
export function planTransportRouteAt(
  grid: TileGrid,
  rideItem: InventedRideInfo,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  stations: readonly [TransportStationCandidate, TransportStationCandidate],
): TransportRouteProposal | null {
  const [s1, s2] = stations;
  if (!stationStillFits(grid, { ...s1, spec }) || !stationStillFits(grid, { ...s2, spec })) return null;
  return routeTransportLoop(grid, rideItem, spec, segmentsByType, pathStyle, s1, s2);
}

/**
 * Finds and routes multi-station (2-station closed loop) transport ride proposals
 * connecting separated areas of the park, keeping terrain/path/scenery clear.
 */
export function planTransportRideRoutes(
  grid: TileGrid,
  rideItem: InventedRideInfo,
  spec: CoasterRideSpec,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  ctx: SiteSearchContext = {},
  opts: { maxProposals?: number; minStationDist?: number } = {},
): TransportRouteProposal[] {
  const maxProposals = opts.maxProposals ?? 4;
  const minStationDist = opts.minStationDist ?? 10;

  const stations = findStationCandidates(grid, spec, segmentsByType, ctx);
  if (stations.length < 2) return [];

  // Rank station pairs connecting distinct park zones cleanly
  const pairs: Array<{ s1: TransportStationCandidate; s2: TransportStationCandidate; dist: number; pairScore: number }> = [];
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const s1 = stations[i]!;
      const s2 = stations[j]!;
      const p1 = { x: worldToTile(s1.origin.x), y: worldToTile(s1.origin.y) };
      const p2 = { x: worldToTile(s2.origin.x), y: worldToTile(s2.origin.y) };
      const dist = manhattan(p1, p2);
      if (dist < minStationDist || dist > 48) continue;

      // Ensure station & hut footprints don't touch or overlap
      const keys1 = new Set([
        ...s1.stationTiles.map((t) => tileKey(t.x, t.y)),
        tileKey(s1.entrance.x, s1.entrance.y),
        tileKey(s1.exit.x, s1.exit.y),
      ]);
      const overlaps =
        s2.stationTiles.some((t) => keys1.has(tileKey(t.x, t.y))) ||
        keys1.has(tileKey(s2.entrance.x, s2.entrance.y)) ||
        keys1.has(tileKey(s2.exit.x, s2.exit.y));
      if (overlaps) continue;

      const dzPenalty = Math.abs(s1.origin.z - s2.origin.z) * 1.5;
      const pairScore = Math.min(dist, 28) * 2 + Math.min(10, s1.trafficScore) + Math.min(10, s2.trafficScore) - dzPenalty
        - (s1.queuePenalty ?? 0) - (s2.queuePenalty ?? 0);
      pairs.push({ s1, s2, dist, pairScore });
    }
  }
  pairs.sort((a, b) => b.pairScore - a.pairScore);

  const proposals: TransportRouteProposal[] = [];
  const maxPairsToTry = 14;
  let tried = 0;

  for (const { s1, s2 } of pairs) {
    if (proposals.length >= maxProposals || tried >= maxPairsToTry) break;
    tried++;

    const proposal = routeTransportLoop(grid, rideItem, spec, segmentsByType, pathStyle, s1, s2);
    if (proposal) proposals.push(proposal);
  }

  return proposals;
}
