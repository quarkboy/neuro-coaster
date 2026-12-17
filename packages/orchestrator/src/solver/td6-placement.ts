import {
  isStationLaunchMode,
  CLEARANCE_Z,
  HEIGHT_UNIT_Z,
  LAND_STEP_Z,
  MAX_HUT_HEIGHT_Z,
  RIDE_ENTRANCE_HEIGHT_Z,
  TILE_SIZE,
  RideSetVehicleType,
  RideSetSetting,
  RideStatus,
  RideType,
  TrackElemType,
  TrackPlaceFlag,
  dirDelta,
  reverseDir,
  rotateXY,
  tileKey,
  tileToWorld,
  worldToTile,
  type InventedRideInfo,
  type TileSummary,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { planDiversion, type Diversion } from "./path-diversion.ts";
import { boatCanReturn, dockHeight, towerTypes, type CustomRideLayout } from "./custom-rides.ts";
import { RIGHTS_CLEARANCE_Z, effectiveGroundZ, groundTopZ, type TileGrid } from "../world/tile-grid.ts";
import { configureStep, optionalStep, type BuildPlan, type BuildStep } from "./build-plan.ts";
import type { SiteSearchContext } from "./flat-rides.ts";
import { findCandidateSites, type CandidateSite, type RelativeTileOffset } from "./footprints.ts";
import {
  findPath,
  findQueue,
  pathToSimulatedSteps,
  type FootpathStyleConfig,
  type PlannedPathTile,
  type ZInterval,
} from "./pathfinder.ts";
import { DEFAULT_PATH_HEIGHT, distancesToPaths } from "./path-scoring.ts";
import { queueTarget, rankQueueSites } from "./queue-length.ts";
import type { ParsedTd6 } from "./td6.ts";
import { hutDoorstep, pathSteps, trackPlaceStep } from "./track-steps.ts";
import { translatePiece, walkTrack, type WalkedPiece } from "./track-walker.ts";

export type TrackDesign = ParsedTd6 | CustomRideLayout;

/** Extra heights tried above the lowest fitting origin, to clear obstacles for paths. */
const ORIGIN_Z_OFFSETS = [0, LAND_STEP_Z, 2 * LAND_STEP_Z];

interface Td6Hut {
  /** Tile offset from the design origin (or absolute tile once placed). */
  x: number;
  y: number;
  /** Z relative to the origin (or absolute once placed). */
  z: number;
  /** Direction pointing from the hut into the station. */
  direction: number;
  isExit: boolean;
}

/**
 * A track design walked at one rotation, relative to its origin tile at Z 0.
 * Translating it to a site is pure arithmetic, so a design is walked once per
 * rotation however many sites are tried.
 */
interface Td6Layout {
  rotation: number;
  pieces: WalkedPiece[];
  generated?: boolean;
  huts: Td6Hut[];
  /** Distinct tiles the track covers, as offsets from the origin tile. */
  footprint: RelativeTileOffset[];
  dock?: boolean;
  guided?: boolean;
  maze?: boolean;
  targetQueueTiles?: number;
}

const STATION_PIECES = new Set<number>([
  TrackElemType.END_STATION, TrackElemType.BEGIN_STATION, TrackElemType.MIDDLE_STATION,
]);

function designQueueTarget(td6: TrackDesign): number {
  return queueTarget(td6.rideType, "kind" in td6 ? undefined : td6.numberOfCarsPerTrain);
}

export function layoutTd6(
  td6: TrackDesign,
  rotation: number,
  segmentsByType: Map<number, TrackSegmentInfo>,
  partial = false,
): Td6Layout | null {
  const rot = rotation & 3;
  const generated = "kind" in td6;
  const maze = generated && td6.rideType === RideType.MAZE;
  // The maze tool always starts in the NW quadrant. Rotating the doors
  // without rotating the initial quadrant would leave a sealed entrance.
  if (maze && rot !== 0) return null;
  const walked = maze ? {
    pieces: td6.trackElements.map(p => {
      const x = p.mazeX! * TILE_SIZE / 2, y = p.mazeY! * TILE_SIZE / 2;
      return { x, y, z: 0, direction: p.direction!, tiles: [
        { x: worldToTile(x), y: worldToTile(y), lowZ: 0, highZ: CLEARANCE_Z },
      ] };
    }),
    end: { x: 0, y: 0, z: 0, direction: 0 },
  } : walkTrack(
    td6.trackElements.map((el) => el.type),
    segmentsByType,
    { x: 0, y: 0, z: 0, direction: rot },
  );
  if (!walked) return null;

  const seen = new Set<string>();
  const footprint: RelativeTileOffset[] = [];
  for (const piece of walked.pieces) {
    for (const t of piece.tiles) {
      const k = tileKey(t.x, t.y);
      if (!seen.has(k)) {
        seen.add(k);
        footprint.push({ dx: t.x, dy: t.y });
      }
    }
  }

  const huts = td6.entranceElements.map((ent) => {
    const off = rotateXY(ent.tileX, ent.tileY, rot);
    return {
      x: off.x,
      y: off.y,
      z: ent.zUnits * HEIGHT_UNIT_Z,
      direction: (rot + ent.direction) & 3,
      isExit: ent.isExit,
    };
  });

  const dock = generated && (td6.rideType === RideType.BOAT_HIRE || td6.rideType === RideType.SUBMARINE_RIDE);
  const guided = dock && td6.trackElements.some(p => !STATION_PIECES.has(p.type));
  const openEnded = towerTypes.has(td6.rideType) || td6.rideType === RideType.CHAIRLIFT || (dock && !guided);
  if (!partial && generated && !openEnded && (walked.end.x || walked.end.y || walked.end.z || walked.end.direction !== rot)) {
    return null;
  }
  return { targetQueueTiles: designQueueTarget(td6), dock, guided, maze, generated, rotation: rot, pieces: walked.pieces, huts, footprint };
}

/** Per-tile Z ranges the track occupies once the layout is placed at `origin`/`originZ`. */
export function td6TrackZIntervals(
  layout: Td6Layout,
  origin: TileXY,
  originZ: number,
): Map<string, ZInterval[]> {
  const map = new Map<string, ZInterval[]>();
  for (const piece of layout.pieces) {
    for (const t of piece.tiles) {
      const k = tileKey(origin.x + t.x, origin.y + t.y);
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push({ lowZ: originZ + t.lowZ, highZ: originZ + t.highZ });
    }
  }
  return map;
}

// Track placement itself can clear ordinary small scenery. Large scenery
// (including multi-tile redwoods) requires a separate removal action.
function autoClearable(tile: TileSummary) {
  return tile.hasSmallScenery && !tile.features?.length && tile.spans?.every(s => s.kind === "small_scenery");
}

export function aboveScenery(grid: TileGrid, x: number, y: number, intervals: ZInterval[]) {
  const objects = grid.spansAt(x, y).filter(s => s.kind === "small_scenery" || s.kind === "large_scenery");
  return objects.length > 0 && objects.every(s => intervals.every(t => t.lowZ >= s.clearanceZ));
}

interface Td6SitePlan {
  diversion?: Diversion;
  originZ: number;
  /** Lowest origin height at which the whole design clears the terrain. */
  minOriginZ: number;
  pieces: WalkedPiece[];
  entrance: Td6Hut;
  exit: Td6Hut;
  exitPath: PlannedPathTile[];
  queue: PlannedPathTile[];
  extraHuts: Td6Hut[];
}

function placeHut(hut: Td6Hut, origin: TileXY, originZ: number): Td6Hut {
  return { ...hut, x: origin.x + hut.x, y: origin.y + hut.y, z: originZ + hut.z };
}

function waterLevel(grid: TileGrid, site: TileXY, layout: Td6Layout): number | null {
  if (!layout.guided) return dockHeight(grid, site, layout.rotation, layout.pieces.length);
  const z = grid.get(site.x, site.y)?.waterHeight;
  return z && layout.footprint.every(({dx,dy}) => {
    const t = grid.get(site.x + dx, site.y + dy);
    return t?.owned && t.waterHeight === z && groundTopZ(t) <= z && !t.hasScenery && !t.hasPath &&
      !t.hasEntrance && !t.hasTrack && !t.wallEdges;
  }) ? z : null;
}

/**
 * Fits a walked design onto the terrain at `site`: finds the lowest origin
 * height that clears the ground, then routes exit and queue paths (bridging
 * over or passing under the design's own track where needed).
 */
export function planTd6AtSite(grid: TileGrid, layout: Td6Layout, site: TileXY, secondZ?: number, fixedZ?: number): Td6SitePlan | null {
  const waterZ = layout.dock ? waterLevel(grid, site, layout) : null;
  if (layout.dock && waterZ === null) return null;
  let requiredOriginZ = -Infinity;
  for (const piece of layout.pieces) {
    for (const pt of piece.tiles) {
      const t = grid.get(site.x + pt.x, site.y + pt.y);
      if (!t || (!t.owned && !t.hasRights)) return null;
      if (layout.generated && (t.hasScenery || t.hasTrack || t.hasEntrance || t.hasPath)) return null;
      const ground = waterZ ?? effectiveGroundZ(t);
      const req = (t.owned ? ground : Math.max(ground, t.surfaceZ + RIGHTS_CLEARANCE_Z)) - pt.lowZ;
      if (req > requiredOriginZ) requiredOriginZ = req;
    }
  }
  if (!Number.isFinite(requiredOriginZ)) return null;

  const pair = secondZ === undefined ? layout.huts : layout.huts.slice(2);
  const relEntrance = pair.find((h) => !h.isExit);
  const relExit = pair.find((h) => h.isExit);
  if (!relEntrance || !relExit) return null;

  const entGround = grid.get(site.x + relEntrance.x, site.y + relEntrance.y);
  const exitGround = grid.get(site.x + relExit.x, site.y + relExit.y);
  const clearHut = (tile: TileSummary) => {
    if (!layout.generated) return grid.isClearForBuilding(tile.x, tile.y, autoClearable(tile));
    return grid.isClearForDeck(tile.x, tile.y, false) &&
      (waterZ === null || (tile.waterHeight <= waterZ && groundTopZ(tile) <= waterZ));
  };
  if (!entGround || !exitGround || !clearHut(entGround) || !clearHut(exitGround)) return null;

  if (waterZ === null) {
    requiredOriginZ = Math.max(
      requiredOriginZ,
      effectiveGroundZ(entGround) - relEntrance.z,
      effectiveGroundZ(exitGround) - relExit.z,
    );
  }

  let minOriginZ = Math.ceil(requiredOriginZ / HEIGHT_UNIT_Z) * HEIGHT_UNIT_Z;
  // Footpaths sit on 16-unit steps: match the entrance height's parity to the ground so a queue can meet it.
  const mod = (v: number): number => ((v % LAND_STEP_Z) + LAND_STEP_Z) % LAND_STEP_Z;
  if (waterZ === null && mod(minOriginZ + relEntrance.z) !== mod(entGround.surfaceZ)) {
    minOriginZ += HEIGHT_UNIT_Z;
  }

  const requiredZ = secondZ ?? fixedZ;
  if (requiredZ !== undefined && (requiredZ < minOriginZ || (waterZ !== null && waterZ !== requiredZ))) return null;
  if (layout.maze) minOriginZ = Math.ceil(minOriginZ / LAND_STEP_Z) * LAND_STEP_Z;
  for (const zOffset of requiredZ !== undefined ? [requiredZ - minOriginZ] : waterZ === null ? ORIGIN_Z_OFFSETS : [0]) {
    const originZ = minOriginZ + zOffset;
    if (layout.pieces.some(piece => piece.tiles.some(pt =>
      !grid.permits(grid.get(site.x + pt.x, site.y + pt.y)!, originZ + pt.lowZ, originZ + pt.highZ)))) continue;
    if (layout.huts.some(h => {
      const t = grid.get(site.x + h.x, site.y + h.y);
      return !t || !grid.permits(t, originZ + h.z, originZ + h.z + RIDE_ENTRANCE_HEIGHT_Z);
    })) continue;
    const entrance = placeHut(relEntrance, site, originZ);
    const exit = placeHut(relExit, site, originZ);

    if (secondZ === undefined && (entrance.z - entGround.surfaceZ > MAX_HUT_HEIGHT_Z || exit.z - exitGround.surfaceZ > MAX_HUT_HEIGHT_Z)) {
      continue;
    }
    if (
      grid.hasWallBetween(entrance.x, entrance.y, reverseDir(entrance.direction)) ||
      grid.hasWallBetween(exit.x, exit.y, reverseDir(exit.direction))
    ) {
      continue;
    }

    const qStart = hutDoorstep(entrance);
    const eStart = hutDoorstep(exit);
    const trackZ = td6TrackZIntervals(layout, site, originZ);
    if (layout.footprint.some(({dx,dy}) => {
      const t = grid.get(site.x+dx, site.y+dy)!;
      return t.hasPath && pathConflict(t, trackZ.get(tileKey(t.x,t.y))!);
    })) continue;
    // Saved track can pass above trees. Unknown scenery heights require
    // a clear tile. A plant-free preview will price any necessary removals.
    if (!layout.generated && layout.footprint.some(({ dx, dy }) => {
      const x = site.x + dx, y = site.y + dy;
      const tile = grid.get(x, y)!;
      return tile.hasScenery && !autoClearable(tile) && !aboveScenery(grid, x, y, trackZ.get(tileKey(x, y))!);
    })) continue;
    const hutKeys = layout.huts.map(h => tileKey(site.x + h.x, site.y + h.y));
    if (waterZ !== null && !layout.guided) {
      if (!boatCanReturn(grid, site, layout.rotation, layout.pieces.length, waterZ, [entrance, exit])) return null;
      // Leave both ends open for boats, even under elevated walkways.
      const { dx, dy } = dirDelta(layout.rotation);
      hutKeys.push(tileKey(site.x - dx, site.y - dy),
        tileKey(site.x + dx * layout.pieces.length, site.y + dy * layout.pieces.length));
    }

    // A lift upper landing may begin well above normal path supports.
    const maxHeightAboveSurface = secondZ === undefined ? undefined : Math.max(DEFAULT_PATH_HEIGHT, relEntrance.z + 3 * LAND_STEP_Z);
    const exitPath = findPath(grid, eStart, [], {
      isQueue: false,
      connectToAnyExistingPath: true,
      dockStart: layout.dock,
      blockedTiles: new Set([...hutKeys, tileKey(qStart.x, qStart.y)]),
      blockedZIntervals: trackZ,
      maxHeightAboveSurface,
      maxIterations: 2500,
    });
    if (!exitPath) continue;

    const queue = findQueue(grid.withSimulatedPaths(pathToSimulatedSteps(exitPath)), qStart, layout.targetQueueTiles ?? 1, {
      dockStart: layout.dock,
      blockedTiles: new Set(hutKeys),
      blockedZIntervals: trackZ,
      maxHeightAboveSurface,
      maxIterations: 2500,
    });
    if (!queue) continue;
    const extraHuts: Td6Hut[] = [];
    if (layout.generated && layout.huts.length === 4 && secondZ === undefined) {
      const next = grid.withSimulatedPaths(pathToSimulatedSteps([...exitPath, ...queue]));
      const second = planTd6AtSite(next, layout, site, originZ);
      if (!second) continue;
      extraHuts.push(second.entrance, second.exit);
      exitPath.push(...second.exitPath);
      queue.push(...second.queue);
    }

    return {
      originZ,
      minOriginZ,
      pieces: layout.pieces.map((p) => translatePiece(p, site.x, site.y, originZ)),
      entrance,
      exit,
      exitPath,
      queue,
      extraHuts,
    };
  }

  return null;
}

/** Matches a parsed `.td6` design to an invented ride object in the current park. */
export function matchTd6ToInventedRide(
  td6: ParsedTd6,
  inventedRides: InventedRideInfo[],
): InventedRideInfo | undefined {
  // Legacy ride types can represent multiple modern rides (e.g. steel
  // and spinning Wild Mouse). Never substitute another researched vehicle.
  const wanted = td6.vehicleObjectId.trim().toUpperCase();
  if (wanted) return inventedRides.find(r => r.legacyIdentifier?.trim().toUpperCase() === wanted);
  const candidates = inventedRides.filter(r => r.rideType === td6.rideType);
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Default ticket price (tenths of a dollar) derived from a design's stored excitement. */
function defaultTd6Price(td6: ParsedTd6): number {
  return Math.max(20, Math.round(td6.excitement / 15));
}

/** Covered slide pieces repeat the open ones this many ids later. */
const COVERED_SLIDE_OFFSET = 65;

/** Uphill slide pieces, open or covered. */
function isDinghyClimb(type: number): boolean {
  const open = type >= COVERED_SLIDE_OFFSET ? type - COVERED_SLIDE_OFFSET : type;
  return open >= TrackElemType.UP_25 && open <= TrackElemType.UP_25_TO_FLAT;
}

export function designTrackSteps(
  td6: TrackDesign, rideItem: InventedRideInfo, layout: Td6Layout, pieces: WalkedPiece[],
): BuildStep[] {
  const generated = "kind" in td6;
  return pieces.map((piece, i) => {
    if (generated) {
      const type = td6.trackElements[i]!.type;
      if (layout.maze) {
        const { x, y, z, direction } = piece;
        return { kind: "track", tile: { x: worldToTile(x), y: worldToTile(y) }, z, usesRide: true,
          call: { action: "mazesettrack", args: { x, y, z, direction, mode: td6.trackElements[i]!.mode, isInitialPlacement: i === 0 } } };
      }
      return trackPlaceStep({ ...piece, type,
        hasChain: td6.rideType === RideType.DINGHY_SLIDE && isDinghyClimb(type),
        brakeSpeed: type === TrackElemType.BRAKES ? 4 : 0,
      }, rideItem.rideType);
    }
    const el = td6.trackElements[i]!;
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
          trackType: el.type,
          rideType: rideItem.rideType,
          brakeSpeed: el.brakeBoosterSpeed,
          colour: el.colourScheme,
          seatRotation: el.seatRotation,
          trackPlaceFlags:
            (el.hasChain ? TrackPlaceFlag.CHAIN_LIFT : 0) | (el.isInverted ? TrackPlaceFlag.INVERTED : 0),
          isFromTrackDesign: true,
        },
      },
      usesRide: true,
    };
  });
}

/** Turns a fitted design into the ordered actions that build, configure and open the coaster. */
export function td6BuildPlan(
  td6: TrackDesign,
  rideItem: InventedRideInfo,
  layout: Td6Layout,
  site: TileXY,
  sitePlan: Td6SitePlan,
  pathStyle: FootpathStyleConfig,
): BuildPlan {
  const generated = "kind" in td6;
  const steps = designTrackSteps(td6, rideItem, layout, sitePlan.pieces);

  for (const [i, hut] of [sitePlan.entrance, sitePlan.exit, ...sitePlan.extraHuts].entries()) {
    steps.push({
      kind: hut.isExit ? "exit" : "entrance",
      tile: { x: hut.x, y: hut.y },
      z: hut.z,
      call: {
        action: "rideentranceexitplace",
        args: {
          x: tileToWorld(hut.x),
          y: tileToWorld(hut.y),
          direction: hut.direction,
          // Saved designs resolve each door against the built track before placement.
          ...(generated ? { station: Math.floor(i / 2) } : {}),
          isExit: hut.isExit,
        },
      },
      usesRide: true,
    });
  }

  // Direct placement builds individual track pieces and skips OpenRCT2's
  // TrackDesignAction. Its default circuit mode cannot open a shuttle.
  if (!generated) {
    steps.push(configureStep("ridesetsetting", { setting: RideSetSetting.MODE, value: td6.rideMode }));
    if (isStationLaunchMode(td6.rideMode)) {
      steps.push(configureStep("ridesetsetting", { setting: RideSetSetting.OPERATION, value: td6.operationSetting }));
    }
  }

  if (!generated && td6.numberOfTrains > 0 && td6.numberOfCarsPerTrain > 0) {
    steps.push(
      configureStep("ridesetvehicle", {
        type: RideSetVehicleType.NUM_TRAINS,
        value: td6.numberOfTrains,
        colour: 0,
      }),
      configureStep("ridesetvehicle", {
        type: RideSetVehicleType.NUM_CARS_PER_TRAIN,
        value: td6.numberOfCarsPerTrain,
        colour: 0,
      }),
    );
  }

  if (!generated) {
    // In the game's order. It also builds on when a setting is out of range for the ride.
    for (const [setting, value] of [
      [RideSetSetting.DEPARTURE, td6.departFlags],
      [RideSetSetting.MIN_WAITING_TIME, td6.minWaitingTime],
      [RideSetSetting.MAX_WAITING_TIME, td6.maxWaitingTime],
      [RideSetSetting.LIFT_HILL_SPEED, td6.liftHillSpeed],
      [RideSetSetting.NUM_CIRCUITS, Math.max(1, td6.numCircuits)],
    ]) steps.push(optionalStep("ridesetsetting", { setting, value }));
  }

  steps.push(...pathSteps(sitePlan.exitPath, pathStyle), ...pathSteps(sitePlan.queue, pathStyle));
  steps.push(
    ...(generated ? [] : [optionalStep("ridesetname", { name: td6.name })]),
    configureStep("ridesetprice", { price: generated ? 20 : defaultTd6Price(td6), isPrimaryPrice: true }),
    { kind: "open", call: { action: "ridesetstatus", args: { status: RideStatus.OPEN } }, usesRide: true },
  );

  const footprint: TileXY[] = [
    ...layout.footprint.map((m) => ({ x: site.x + m.dx, y: site.y + m.dy })),
    ...[sitePlan.entrance, sitePlan.exit, ...sitePlan.extraHuts, ...sitePlan.exitPath, ...sitePlan.queue]
      .map(({ x, y }) => ({ x, y })),
  ];

  return {
    kind: generated ? "custom_ride" : "td6_coaster",
    label: td6.name,
    site: { x: site.x, y: site.y },
    rotation: layout.rotation,
    baseZ: sitePlan.originZ,
    diversion: sitePlan.diversion,
    footprint: sitePlan.diversion ? [...footprint, ...sitePlan.diversion.remove, ...sitePlan.diversion.bypass]
      .map(({x,y}) => ({x,y})) : footprint,
    ride: { rideType: rideItem.rideType, rideObject: rideItem.objectIndex },
    ...(!generated ? {
      design: { name: td6.name },
      trackIntervals: td6TrackZIntervals(layout, site, sitePlan.originZ),
    } : {}),
    steps,
    queueTiles: sitePlan.queue.length,
    exitTiles: sitePlan.exitPath.length,
  };
}

/** Huts are checked separately and must be on owned land. */
function trackSiteClear(grid: TileGrid, origin: TileXY, layout: Td6Layout): boolean {
  return layout.footprint.every(({dx, dy}) => {
    const t = grid.get(origin.x + dx, origin.y + dy);
    return t && (t.owned || t.hasRights) && !t.isParkEntrance && !t.hasEntrance && !t.hasTrack &&
      (!layout.generated || (!t.hasPath && !t.hasScenery)) && (layout.generated || !t.waterHeight);
  });
}

export function pathConflict(t: TileSummary, track: ZInterval[]) {
  const paths = t.spans?.filter(s => s.kind === "path");
  return !paths || paths.length !== 1 + (t.upperPaths?.length ?? 0) ||
    paths.some(p => track.some(z => p.clearanceZ > z.lowZ && p.baseZ < z.highZ));
}

// A separate search pass keeps destructive choices out of ordinary builds.
// Determine the minimum working height, then restore all non-conflicting decks
// and route both station doors against the proposed replacement network.
function divertedSite(grid: TileGrid, layout: Td6Layout, site: TileXY): Td6SitePlan | null {
  if (layout.generated) return null;
  const huts = layout.huts.map(h => ({x: h.x+site.x, y: h.y+site.y}));
  const cells = [...huts, ...layout.footprint.map(t => ({x: t.dx+site.x, y:t.dy+site.y}))];
  const paths = [...new Set(cells.flatMap(c => {
    const t = grid.get(c.x,c.y);
    return t?.hasPath ? [t] : [];
  }))];
  if (!paths.length) return null;
  const preview = planTd6AtSite(grid.withoutPaths(paths), layout, site);
  if (!preview) return null;
  const track = td6TrackZIntervals(layout,site,preview.originZ);
  const remove = paths.filter(t => huts.some(h => h.x === t.x && h.y === t.y) ||
    pathConflict(t, track.get(tileKey(t.x,t.y))!));
  const change = planDiversion(grid,remove,huts,track);
  if (!change) return null;
  const final = planTd6AtSite(change.grid,layout,site,undefined,preview.originZ);
  if (!final || [...final.queue,...final.exitPath].some(p => remove.some(t => t.x === p.x && t.y === p.y))) return null;
  return {...final, diversion: change.diversion};
}

/** Plans one design at one site and rotation; null if it does not fit or cannot be connected. */
export function planTd6At(
  grid: TileGrid,
  td6: TrackDesign,
  rideItem: InventedRideInfo,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  site: TileXY,
  rotation: number,
  divert = false,
): BuildPlan | null {
  const layout = layoutTd6(td6, rotation, segmentsByType);
  if (!layout || layout.huts.length < 2) return null;
  if (!layout.dock && !trackSiteClear(grid, site, layout)) {
    return null;
  }
  const sitePlan = divert ? divertedSite(grid, layout, site) : planTd6AtSite(grid, layout, site);
  return sitePlan ? td6BuildPlan(td6, rideItem, layout, site, sitePlan, pathStyle) : null;
}

interface PlannedTd6Site {
  pieces: WalkedPiece[];
  site: CandidateSite;
  rotation: number;
  plan: BuildPlan;
  /** True when the design had to be raised above the lowest terrain-clearing height. */
  elevated: boolean;
}

/**
 * Lazily yields buildable sites for a track design across all four rotations,
 * most promising first. Each site is only path-planned when the consumer asks
 * for it, so taking the first few is cheap.
 */
export function* planTd6Sites(
  grid: TileGrid,
  td6: TrackDesign,
  rideItem: InventedRideInfo,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  ctx: SiteSearchContext = {},
  divert = false,
): Generator<PlannedTd6Site> {
  const sites = unrankedTd6Sites(grid, td6, rideItem, segmentsByType, pathStyle, ctx, divert);
  yield* rankQueueSites(sites, designQueueTarget(td6));
}

function* unrankedTd6Sites(
  grid: TileGrid,
  td6: TrackDesign,
  rideItem: InventedRideInfo,
  segmentsByType: Map<number, TrackSegmentInfo>,
  pathStyle: FootpathStyleConfig,
  ctx: SiteSearchContext = {},
  divert = false,
): Generator<PlannedTd6Site> {
  const ranked: Array<{ site: CandidateSite; layout: Td6Layout }> = [];
  for (let rot = 0; rot < 4; rot++) {
    const layout = layoutTd6(td6, rot, segmentsByType);
    if (!layout || layout.huts.length < 2) continue;
    const distances = layout.dock ? distancesToPaths(grid) : null;
    const doors = layout.huts.map(hutDoorstep);
    const door = hutDoorstep(layout.huts.find((hut) => hut.isExit)!);
    const sites = findCandidateSites(grid, {
      accessDistance: distances ? ({ x, y }) =>
        distances[(y + door.y) * grid.width + x + door.x] ?? -1 : undefined,
      tileMask: layout.footprint,
      allowScenery: false,
      acceptsFootprint: layout.dock
        ? (origin) => {
            const water = waterLevel(grid, origin, layout);
            if (water === null) return false;
            // Avoid filling the shortlist with docks too deep for the first
            // ramp, or too close to land for the huts at water level.
            return layout.huts.every((hut, i) => {
              const h = grid.get(origin.x + hut.x, origin.y + hut.y);
              const d = grid.get(origin.x + doors[i]!.x, origin.y + doors[i]!.y);
              return h?.owned && groundTopZ(h) <= water && water - h.surfaceZ <= MAX_HUT_HEIGHT_Z &&
                d?.owned && !d.hasScenery && d.surfaceZ <= water && water - d.surfaceZ <= DEFAULT_PATH_HEIGHT - LAND_STEP_Z;
            });
          }
        : origin => trackSiteClear(grid, origin, layout) && (!divert ||
          layout.huts.some(h => grid.get(origin.x+h.x,origin.y+h.y)?.hasPath) ||
          layout.footprint.some(t => grid.get(origin.x+t.dx,origin.y+t.dy)?.hasPath)),
      maxRelief: layout.generated && !layout.dock ? 3 * LAND_STEP_Z : undefined,
      existingRides: ctx.existingRides,
      rideType: rideItem.rideType,
      heatCells: ctx.heatCells,
      maxPathDistance: layout.dock ? 32 : 16,
      limit: layout.dock ? 40 : divert ? 20 : 12,
      minSpacing: layout.dock || divert ? 1 : 6,
      requireFlat: false,
    });
    for (const site of sites) {
      ranked.push({ site, layout });
    }
  }
  ranked.sort((a, b) => b.site.score - a.site.score);

  for (const { site, layout } of ranked) {
    const sitePlan = divert ? divertedSite(grid, layout, site) : planTd6AtSite(grid, layout, site);
    if (!sitePlan) continue;
    yield {
      site,
      rotation: layout.rotation,
      pieces: sitePlan.pieces,
      plan: td6BuildPlan(td6, rideItem, layout, site, sitePlan, pathStyle),
      elevated: sitePlan.originZ > sitePlan.minOriginZ,
    };
  }
}
