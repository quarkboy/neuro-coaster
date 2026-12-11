import {
  LAND_STEP_Z,
  RideStatus,
  TrackElemType,
  dirDelta,
  manhattan,
  reverseDir,
  tileKey,
  tileToWorld,
  worldToTile,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type InventedRideInfo,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { addOccupiedSpans, buildOccupiedSpans, maxTrackHeightZ } from "../coaster/catalog.ts";
import { findReturnToStationPath } from "../coaster/router.ts";
import {
  CUSTOM_STATION_TYPES,
  routeStationPaths,
  type StationHutSpec,
} from "../coaster/station-sites.ts";
import type { SiteSearchContext } from "./flat-rides.ts";
import type { BuildPlan, BuildStep } from "./build-plan.ts";
import {
  pathTileToActionCall,
  pathToSimulatedSteps,
  type FootpathStyleConfig,
  type PlannedPathTile,
} from "./pathfinder.ts";
import { walkTrack, type PieceTile, type TrackHead, type WalkedPiece } from "./track-walker.ts";
import { effectiveGroundZ, type TileGrid } from "../world/tile-grid.ts";

const E = TrackElemType;

/** Nominal low fare ($0.50 = 5 tenths) so guests use transport rides to redistribute across zones. */
export const TRANSPORT_DEFAULT_PRICE_TENTHS = 5;

const MAX_HUT_HEIGHT = 64;
const TRANSPORT_Z_OFFSETS = [32, 16, 0, 48] as const;

interface TransportStationCandidate {
  origin: TrackHead;
  end: TrackHead;
  stationTiles: TileXY[];
  stationPieceTiles: PieceTile[];
  stationPieces: CoasterSimPieceInput[];
  entrance: StationHutSpec;
  exit: StationHutSpec;
  nearestPathDist: number;
  trafficScore: number;
}

export interface TransportRouteProposal {
  plan: BuildPlan;
  summary: string;
  station1: TileXY;
  station2: TileXY;
  totalPieces: number;
  elevated: boolean;
}

const HUT_LAYOUTS: ReadonlyArray<{ entIdx: number; exitIdx: number; entSide: 1 | 3; exitSide: 1 | 3 }> = [
  { entIdx: 1, exitIdx: 2, entSide: 3, exitSide: 3 },
  { entIdx: 1, exitIdx: 2, entSide: 1, exitSide: 1 },
  { entIdx: 0, exitIdx: 3, entSide: 3, exitSide: 3 },
  { entIdx: 0, exitIdx: 3, entSide: 1, exitSide: 1 },
  { entIdx: 1, exitIdx: 2, entSide: 3, exitSide: 1 },
];

function findStationCandidates(
  grid: TileGrid,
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

  const mod = (v: number): number => ((v % LAND_STEP_Z) + LAND_STEP_Z) % LAND_STEP_Z;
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
      if (!anchor || !anchor.owned || !grid.isClearForBuilding(x, y, true)) continue;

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
        const stationTiles: TileXY[] = [];
        let ok = true;
        let maxGroundZ = -Infinity;

        for (const wp of rel.pieces) {
          const tx = x + worldToTile(wp.x);
          const ty = y + worldToTile(wp.y);
          const t = grid.get(tx, ty);
          if (!t || !t.owned || !grid.isClearForBuilding(tx, ty, true)) {
            ok = false;
            break;
          }
          stationTiles.push({ x: tx, y: ty });
          maxGroundZ = Math.max(maxGroundZ, effectiveGroundZ(t));
        }
        if (!ok || stationTiles.length !== 4) continue;

        const ahead = grid.get(stationTiles[3]!.x + fwd.dx, stationTiles[3]!.y + fwd.dy);
        const behind = grid.get(stationTiles[0]!.x - fwd.dx, stationTiles[0]!.y - fwd.dy);
        if (!ahead || !ahead.owned || ahead.isParkEntrance || !behind || !behind.owned || behind.isParkEntrance) {
          continue;
        }

        for (const layout of HUT_LAYOUTS) {
          const entS = stationTiles[layout.entIdx]!;
          const exitS = stationTiles[layout.exitIdx]!;
          const entDir = (dir + layout.entSide) & 3;
          const exitDir = (dir + layout.exitSide) & 3;
          const ed1 = dirDelta(entDir);
          const ed2 = dirDelta(exitDir);

          const entX = entS.x + ed1.dx;
          const entY = entS.y + ed1.dy;
          const exitX = exitS.x + ed2.dx;
          const exitY = exitS.y + ed2.dy;
          if (entX === exitX && entY === exitY) continue;

          const eg = grid.get(entX, entY);
          const xg = grid.get(exitX, exitY);
          if (!eg || !xg || !grid.isClearForBuilding(entX, entY, true) || !grid.isClearForBuilding(exitX, exitY, true)) {
            continue;
          }

          const reqZ = Math.max(maxGroundZ, effectiveGroundZ(eg), effectiveGroundZ(xg));
          let baseZ = Math.ceil(reqZ / 8) * 8;
          if (mod(baseZ) !== mod(eg.surfaceZ)) baseZ += 8;

          let matchedZ: number | null = null;
          let entrance: StationHutSpec | null = null;
          let exit: StationHutSpec | null = null;

          for (const zOff of TRANSPORT_Z_OFFSETS) {
            const z = baseZ + zOff;
            if (z - eg.surfaceZ > MAX_HUT_HEIGHT || z - xg.surfaceZ > MAX_HUT_HEIGHT) continue;
            if (
              effectiveGroundZ(ahead) > z ||
              effectiveGroundZ(behind) > z ||
              !grid.isZRangeFree(ahead.x, ahead.y, z, z + 32) ||
              !grid.isZRangeFree(behind.x, behind.y, z, z + 32)
            ) {
              continue;
            }
            const entSpec: StationHutSpec = { x: entX, y: entY, z, direction: reverseDir(entDir) };
            const exitSpec: StationHutSpec = { x: exitX, y: exitY, z, direction: reverseDir(exitDir) };
            if (
              grid.hasWallBetween(entSpec.x, entSpec.y, reverseDir(entSpec.direction)) ||
              grid.hasWallBetween(exitSpec.x, exitSpec.y, reverseDir(exitSpec.direction))
            ) {
              continue;
            }
            matchedZ = z;
            entrance = entSpec;
            exit = exitSpec;
            break;
          }

          if (matchedZ === null || !entrance || !exit) continue;

          const origin: TrackHead = { x: tileToWorld(x), y: tileToWorld(y), z: matchedZ, direction: dir };
          const walked = walkTrack(CUSTOM_STATION_TYPES, segmentsByType, origin);
          if (!walked) continue;

          const cellKey = `${Math.floor(x / 8)},${Math.floor(y / 8)}`;
          geomCandidates.push({
            origin,
            end: walked.end,
            stationTiles,
            stationPieceTiles: walked.pieces.flatMap((wp) => wp.tiles),
            stationPieces: walked.pieces.map((wp, i) => ({
              type: CUSTOM_STATION_TYPES[i]!,
              x: wp.x,
              y: wp.y,
              z: wp.z,
              direction: wp.direction,
            })),
            hutOptions: [{ entrance, exit }],
            nearestPathDist,
            trafficScore: (heatScores.get(cellKey) ?? 0) - nearestPathDist * 2,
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
    const paths = routeStationPaths(grid, c.origin, c.stationPieces, segmentsByType, hut.entrance, hut.exit);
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
    });
    if (candidates.length >= 10) break;
  }

  return candidates;
}

function makeTrackStep(piece: CoasterSimPieceInput, rideType: number): BuildStep {
  return {
    kind: "track",
    tile: { x: worldToTile(piece.x), y: worldToTile(piece.y) },
    z: piece.z,
    call: {
      action: "trackplace",
      args: {
        x: piece.x,
        y: piece.y,
        z: piece.z,
        direction: piece.direction,
        trackType: piece.type,
        rideType,
        brakeSpeed: piece.brakeSpeed ?? 0,
        colour: 0,
        seatRotation: 0,
        trackPlaceFlags: 0,
        isFromTrackDesign: false,
      },
    },
    usesRide: true,
  };
}

function makePathSteps(path: PlannedPathTile[], style: FootpathStyleConfig): BuildStep[] {
  return [...path].reverse().map((p) => ({
    kind: p.isQueue ? "queue" : "path",
    tile: { x: p.x, y: p.y },
    z: p.baseZ,
    call: pathTileToActionCall(p, style),
    usesRide: false,
  }));
}

function makeHutStep(hut: StationHutSpec, station: number, isExit: boolean): BuildStep {
  return {
    kind: isExit ? "exit" : "entrance",
    tile: { x: hut.x, y: hut.y },
    z: hut.z,
    call: {
      action: "rideentranceexitplace",
      args: {
        x: tileToWorld(hut.x),
        y: tileToWorld(hut.y),
        direction: hut.direction,
        station,
        isExit,
      },
    },
    usesRide: true,
  };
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

  const stations = findStationCandidates(grid, segmentsByType, ctx);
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
      const pairScore = Math.min(dist, 28) * 2 + Math.min(10, s1.trafficScore) + Math.min(10, s2.trafficScore) - dzPenalty;
      pairs.push({ s1, s2, dist, pairScore });
    }
  }
  pairs.sort((a, b) => b.pairScore - a.pairScore);

  const proposals: TransportRouteProposal[] = [];
  const maxPairsToTry = 14;
  const maxZ = maxTrackHeightZ(spec);
  let tried = 0;

  for (const { s1, s2, dist } of pairs) {
    if (proposals.length >= maxProposals || tried >= maxPairsToTry) break;
    tried++;

    const occ1 = buildOccupiedSpans([
      ...s1.stationPieceTiles,
      ...s2.stationPieceTiles,
      { x: s1.entrance.x, y: s1.entrance.y, lowZ: s1.origin.z, highZ: s1.origin.z + 48 },
      { x: s1.exit.x, y: s1.exit.y, lowZ: s1.origin.z, highZ: s1.origin.z + 48 },
      { x: s2.entrance.x, y: s2.entrance.y, lowZ: s2.origin.z, highZ: s2.origin.z + 48 },
      { x: s2.exit.x, y: s2.exit.y, lowZ: s2.origin.z, highZ: s2.origin.z + 48 },
    ]);

    const legA = findReturnToStationPath(grid, s1.end, s2.origin, spec, segmentsByType, occ1, {
      maxNodes: 3500,
      allowChainClimb: true,
      brakeRunTiles: 0,
      maxHeightAboveGroundZ: maxZ,
    });
    if (!legA.found) continue;

    addOccupiedSpans(occ1, legA.tiles);
    const legB = findReturnToStationPath(grid, s2.end, s1.origin, spec, segmentsByType, occ1, {
      maxNodes: 3500,
      allowChainClimb: true,
      brakeRunTiles: 0,
      maxHeightAboveGroundZ: maxZ,
    });
    if (!legB.found) continue;

    const fullPieces: CoasterSimPieceInput[] = [
      ...s1.stationPieces,
      ...legA.pieces,
      ...s2.stationPieces,
      ...legB.pieces,
    ];

    // Re-route paths with the complete loop's track spans blocked
    const fullWalk = walkTrack(
      fullPieces.map((p) => p.type),
      segmentsByType,
      s1.origin,
    );
    if (!fullWalk) continue;

    const p1 = routeStationPaths(grid, s1.origin, fullPieces, segmentsByType, s1.entrance, s1.exit);
    if (!p1) continue;
    const gridAfter1 = grid
      .withSimulatedPaths(pathToSimulatedSteps(p1.exitPath))
      .withSimulatedPaths(pathToSimulatedSteps(p1.queue));
    const p2 = routeStationPaths(gridAfter1, s1.origin, fullPieces, segmentsByType, s2.entrance, s2.exit);
    if (!p2) continue;

    const steps: BuildStep[] = [
      ...fullPieces.map((pc) => makeTrackStep(pc, rideItem.rideType)),
      makeHutStep(s1.entrance, 0, false),
      makeHutStep(s1.exit, 0, true),
      makeHutStep(s2.entrance, 1, false),
      makeHutStep(s2.exit, 1, true),
      ...makePathSteps(p1.exitPath, pathStyle),
      ...makePathSteps(p1.queue, pathStyle),
      ...makePathSteps(p2.exitPath, pathStyle),
      ...makePathSteps(p2.queue, pathStyle),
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

    proposals.push({
      plan,
      summary: `2-station route (${s1Tile.x},${s1Tile.y}) <-> (${s2Tile.x},${s2Tile.y}) (${dist} tiles apart, ${fullPieces.length} track pcs, Z=${s1.origin.z})`,
      station1: s1Tile,
      station2: s2Tile,
      totalPieces: fullPieces.length,
      elevated,
    });
  }

  return proposals;
}
