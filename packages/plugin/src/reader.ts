import { readAttendance } from "./attendance.ts";
import { GuestFeedback, guestNeeds, navigationComplaint, LitterObservations } from "./observations.ts";
import {
  CLEARANCE_Z,
  ENTRANCE_OBJECT_PARK,
  HEAT_CELL_TILES,
  MapTilesEncoder,
  pathAdditionKind,
  PROTOCOL_VERSION,
  RideFlag,
  TileFlag,
  tileToWorld,
  worldToTile,
  type GetMapTilesParams,
  type GetMapTilesResult,
  type GetRideTracksParams,
  type GetRideTracksResult,
  type GuestHeatCell,
  type GuestsSummary,
  type GuestThoughtSummary,
  type InventedRideInfo,
  type LoadedObjectSummary,
  type ParkSnapshot,
  type PingResult,
  type QueryObjectType,
  type ResearchSummary,
  type RideOperation,
  type RideSummary,
  type RideTrackPieceInfo,
  type SampleGuestInfo,
  type StaffSummary,
  type TileSpanKind,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { readFeature } from "./feature.ts";
import { readWall } from "./wall.ts";
import { ownedDecorations } from "./decoration.ts";
import { takeTrackDirty } from "./dirty.ts";
import { getRideOwner, readNetworkInfo } from "./multiplayer.ts";

export const PLUGIN_VERSION = "0.2.0";

export function hasGuiUi(): boolean {
  return typeof ui !== "undefined";
}

export function readPingResult(): PingResult {
  const net = readNetworkInfo();
  return {
    protocolVersion: PROTOCOL_VERSION,
    pluginVersion: PLUGIN_VERSION,
    apiVersion: context.apiVersion,
    hasUi: hasGuiUi(),
    gameMode: context.mode,
    gameSpeed: context.gameSpeed,
    paused: context.paused,
    parkName: park.name,
    networkMode: net.networkMode,
    players: net.players,
  };
}

function readLedger() {
  const gate = park.getMonthlyExpenditure("park_entrance_tickets");
  const running = park.getMonthlyExpenditure("ride_runningcosts");
  const wages = park.getMonthlyExpenditure("wages");
  const marketing = park.getMonthlyExpenditure("marketing");
  const interest = park.getMonthlyExpenditure("interest");
  const research = park.getMonthlyExpenditure("research");
  const tickets = park.getMonthlyExpenditure("park_ride_tickets");
  const sales = park.getMonthlyExpenditure("shop_sales");
  const stock = park.getMonthlyExpenditure("shop_stock");
  const food = park.getMonthlyExpenditure("food_drink_sales");
  const drinks = park.getMonthlyExpenditure("food_drink_stock");
  return tickets.slice(0, 2).map((value, i) => ({
    gate: gate[i], running: running[i], wages: wages[i], marketing: marketing[i], interest: interest[i], research: research[i],
    tickets: value, shopSales: sales[i], shopStock: stock[i], foodSales: food[i], foodStock: drinks[i],
  }));
}

export function readParkSnapshot(pluginTicks: number): ParkSnapshot {
  const obj = scenario.objective;
  const money = !park.getFlag("noMoney");
  const both = park.getFlag("unlockAllPrices");
  const free = park.getFlag("freeParkEntry");
  const flags: ParkFlags[] = ["forbidHighConstruction", "forbidLandscapeChanges", "forbidMarketingCampaigns",
    "forbidTreeRemoval", "preferLessIntenseRides", "preferMoreIntenseRides"];
  return {
    hasUi: hasGuiUi(),
    gameMode: context.mode,
    gameSpeed: context.gameSpeed,
    paused: context.paused,
    date: {
      year: date.year,
      month: date.month,
      day: date.day,
      ticksElapsed: date.ticksElapsed,
      monthTicks: date.monthProgress,
    },
    parkName: park.name,
    parkOpen: park.getFlag("open"),
    rules: {
      gatePrice: money && (!free || both),
      ridePrices: money && (free || both),
      restrictions: flags.filter(f => park.getFlag(f)),
      warningDays: scenario.parkRatingWarningDays,
    },
    ledger: money ? readLedger() : [],
    cash: park.cash,
    bankLoan: park.bankLoan,
    maxBankLoan: park.maxBankLoan,
    parkValue: park.value,
    companyValue: park.companyValue,
    rating: park.rating,
    guests: park.guests,
    attendance: readAttendance(),
    entranceFee: park.entranceFee,
    mapSize: { x: map.size.x, y: map.size.y },
    scenario: {
      name: scenario.name,
      filename: scenario.filename,
      status: scenario.status,
      objectiveType: obj.type,
      objectiveGuests: obj.guests,
      objectiveParkValue: obj.parkValue,
      objectiveYear: obj.year,
      objectiveLength: obj.length,
      objectiveExcitement: obj.excitement,
      objectiveMonthlyIncome: obj.monthlyIncome,
    },
    weather: {
      climate: climate.type,
      current: climate.current.weather,
      temperature: climate.current.temperature,
    },
    rideCount: map.rides.length,
    pluginTicks,
  };
}

export function readRideSummaries(): RideSummary[] {
  return map.rides.map((ride) => {
    const cs = ride.colourSchemes?.[0];
    const owner = getRideOwner(ride.id);
    return {
      id: ride.id,
      name: ride.name,
      type: ride.type,
      classification: ride.classification,
      status: ride.status,
      price: [...ride.price],
      excitement: ride.excitement,
      intensity: ride.intensity,
      nausea: ride.nausea,
      runningCost: ride.runningCost,
      totalProfit: ride.totalProfit,
      totalCustomers: ride.totalCustomers,
      downtime: ride.downtime,
      maintenance: {
        inspectionInterval: ride.inspectionInterval, reliability: ride.reliability, empty: ride.isEmpty,
        departFlags: ride.departFlags, minWait: ride.minimumWaitingTime, maxWait: ride.maximumWaitingTime,
      },
      lengthMetres: ride.rideLength,
      indestructibleTrack: (ride.flags & RideFlag.INDESTRUCTIBLE_TRACK) !== 0,
      brokenDown: (ride.flags & RideFlag.BROKEN_DOWN) !== 0,
      ...((ride.flags & RideFlag.CRASHED) !== 0 ? { crashed: true } : {}),
      ...(owner ? { owner } : {}),
      ...(cs ? { colourScheme: { main: cs.main, additional: cs.additional, supports: cs.supports } } : {}),
      stations: ride.stations
        .flatMap((st, stationIndex) => st && st.start ? [{
          stationIndex,
          queueMinutes: st.queueTime,
          x: st.start.x,
          y: st.start.y,
          z: st.start.z,
          hasEntrance: Boolean(st.entrance && st.entrance.x >= 0),
          ...(st.entrance && st.entrance.x >= 0 ? { entrance: { ...st.entrance } } : {}),
          ...(st.exit && st.exit.x >= 0 ? { exit: { ...st.exit } } : {}),
          hasExit: Boolean(st.exit && st.exit.x >= 0),
        }] : []),
      operation: readRideOperation(ride),
    };
  });
}

/** Most cars a train is followed for when counting them. */
const MAX_CARS_COUNTED = 64;

function readRideOperation(ride: Ride): RideOperation {
  const operation: RideOperation = {
    objectIndex: ride.object.index,
    mode: ride.mode,
    liftHillSpeed: ride.liftHillSpeed,
  };
  // One head car per train; a ride that has never run has none.
  const heads = ride.vehicles.filter((id) => typeof id === "number" && id >= 0 && id !== 0xffff);
  if (heads.length === 0) return operation;
  operation.numTrains = heads.length;
  try {
    let cars = 0;
    let id: number | null = heads[0]!;
    while (id !== null && cars < MAX_CARS_COUNTED) {
      const car = map.getEntity(id) as Car | null;
      if (!car || car.type !== "car") break;
      cars++;
      id = car.nextCarOnTrain;
    }
    if (cars > 0) operation.numCarsPerTrain = cars;
  } catch (_e) {
    // The trains are not on the map (being rebuilt); the count is simply unknown.
  }
  return operation;
}

export function readLoadedObjects(objectType: QueryObjectType): LoadedObjectSummary[] {
  const objects = objectManager.getAllObjects(objectType);
  return objects.map((obj) => {
    const base: LoadedObjectSummary = {
      type: obj.type,
      index: obj.index,
      identifier: obj.identifier,
      legacyIdentifier: obj.legacyIdentifier,
      name: obj.name,
    };
    if (objectType === "ride") {
      const rideObj = obj as RideObject;
      base.rideTypes = [...rideObj.rideType];
      base.shopItem = rideObj.shopItem;
      base.shopItemSecondary = rideObj.shopItemSecondary;
    } else if (objectType === "large_scenery" || objectType === "banner") {
      const feature = obj as SceneryObject & Partial<Pick<LoadedObjectSummary, "availableToBuild" | "flags" | "price" | "isSign">>;
      base.availableToBuild = feature.availableToBuild;
      base.flags = feature.flags;
      base.price = feature.price;
      base.isSign = feature.isSign;
      base.sceneryGroups = [...feature.sceneryGroups];
      if (objectType === "large_scenery") {
        base.footprint = (obj as LargeSceneryObject).tiles.map(t => ({
          x: t.offset.x, y: t.offset.y, z: t.offset.z, zClearance: t.zClearance, corners: t.corners,
        }));
      }
    } else if (objectType === "wall") {
      const wall = obj as WallObject & Partial<Pick<LoadedObjectSummary, "availableToBuild" | "height" | "flags" | "price" | "isSign">>;
      base.availableToBuild = wall.availableToBuild;
      base.flags = wall.flags;
      base.price = wall.price;
      base.height = wall.height;
      base.isSign = wall.isSign;
      base.sceneryGroups = [...wall.sceneryGroups];
    } else if (objectType === "small_scenery") {
      const scObj = obj as SmallSceneryObject & { availableToBuild?: boolean };
      base.availableToBuild = scObj.availableToBuild;
      base.flags = scObj.flags;
      base.price = scObj.price;
      base.height = scObj.height;
      if (scObj.sceneryGroups.length > 0) base.sceneryGroups = [...scObj.sceneryGroups];
    } else if (objectType === "footpath_addition") {
      const addObj = obj as SceneryObject & { availableToBuild?: boolean };
      base.availableToBuild = addObj.availableToBuild;
      if (addObj.sceneryGroups.length > 0) base.sceneryGroups = [...addObj.sceneryGroups];
    } else if (objectType === "scenery_group") {
      const grpObj = obj as SceneryGroupObject;
      base.items = [...grpObj.items];
    }
    return base;
  });
}

const SPAN_KIND_BY_ELEMENT: Record<string, TileSpanKind | undefined> = {
  footpath: "path",
  track: "track",
  small_scenery: "small_scenery",
  large_scenery: "large_scenery",
  entrance: "entrance",
  wall: "wall",
  banner: "banner",
};

/**
 * Reads a tile rectangle into the columnar wire format. Callers needing the
 * whole map should request it in row bands so no single tick does all the work.
 */
export function readMapTiles(params: GetMapTilesParams, agentId?: string): GetMapTilesResult {
  const mapWidth = map.size.x;
  const mapHeight = map.size.y;
  const x0 = Math.max(0, Math.min(mapWidth - 1, params.x0 ?? 0));
  const y0 = Math.max(0, Math.min(mapHeight - 1, params.y0 ?? 0));
  const width = Math.max(0, Math.min(mapWidth - x0, params.width ?? mapWidth - x0));
  const height = Math.max(0, Math.min(mapHeight - y0, params.height ?? mapHeight - y0));

  const enc = new MapTilesEncoder({ mapWidth, mapHeight, x0, y0, width, height,
    construction: {
      heightCap: park.getFlag("forbidHighConstruction"),
      landscapeLocked: park.getFlag("forbidLandscapeChanges"),
      landPrice: park.getFlag("noMoney") ? 0 : park.landPrice,
      rightsPrice: park.getFlag("noMoney") ? 0 : park.constructionRightsPrice,
    },
  });
  for (let ty = y0; ty < y0 + height; ty++) {
    for (let tx = x0; tx < x0 + width; tx++) {
      const tile = map.getTile(tx, ty);
      let surfaceZ = 0;
      let slope = 0;
      let waterHeight = 0;
      let flags = 0;
      let hasPath = false;
      let pathZ = 0;
      let pathSlopeDir: number | null = null;
      let pathEdges = 0;
      let pathIsQueue = false;
      let wallCount = 0;

      for (let i = 0; i < tile.numElements; i++) {
        const el = tile.getElement(i);
        if (el.isGhost) {
          continue;
        }
        if (el.type === "surface") {
          surfaceZ = el.baseZ;
          slope = el.slope;
          waterHeight = el.waterHeight;
          // OwnershipFlag bits in the pinned scripting API.
          if (el.ownership & 8) flags |= TileFlag.LAND_FOR_SALE;
          if (el.ownership & 4) flags |= TileFlag.RIGHTS_FOR_SALE;
          if (el.hasOwnership) flags |= TileFlag.OWNED;
          if (el.hasConstructionRights) flags |= TileFlag.CONSTRUCTION_RIGHTS;
          continue;
        }
        if ((el.type === "large_scenery" && el.sequence === 0) || el.type === "banner" ||
          (el.type === "wall" && el.bannerIndex != null)) enc.feature(readFeature(tx, ty, el, agentId));
        const kind = SPAN_KIND_BY_ELEMENT[el.type];
        if (kind) {
          enc.span(kind, el.baseZ, el.clearanceZ, el.occupiedQuadrants, el.type === "small_scenery" ? el.object : undefined);
        }
        if (el.type === "footpath") {
          // Summarise the lowest path when several are stacked.
          if (hasPath && el.baseZ >= pathZ) {
            enc.upperPath(el.baseZ, el.edges, el.slopeDirection, el.isQueue);
          } else {
            if (hasPath) enc.upperPath(pathZ, pathEdges, pathSlopeDir, pathIsQueue);
            hasPath = true;
            pathZ = el.baseZ;
            pathIsQueue = el.isQueue;
            pathSlopeDir = el.slopeDirection;
            pathEdges = el.edges;
          }
          if (el.isQueue && el.ride !== null) enc.queue(el.baseZ, el.ride, el.station ?? 0);
          const index = el.addition;
          if (index !== null && !el.isAdditionGhost) {
            const obj = objectManager.getObject("footpath_addition", index);
            enc.addition(el.baseZ, index, !!obj && pathAdditionKind(obj) === "bin", !!el.isAdditionBroken);
          }
        } else if (el.type === "track") {
          flags |= TileFlag.HAS_TRACK;
        } else if (el.type === "small_scenery") {
          if (agentId && !(flags & TileFlag.HAS_SMALL_SCENERY)) {
            for (const item of ownedDecorations(tx, ty, agentId)) enc.decoration(item);
          }
          flags |= TileFlag.HAS_SCENERY | TileFlag.HAS_SMALL_SCENERY;
          enc.smallScenery(el.object);
        } else if (el.type === "large_scenery") {
          flags |= TileFlag.HAS_SCENERY;
        } else if (el.type === "entrance") {
          flags |= TileFlag.HAS_ENTRANCE;
          if (el.object === ENTRANCE_OBJECT_PARK) {
            flags |= TileFlag.PARK_ENTRANCE;
          }
        } else if (el.type === "wall") {
          enc.wall(readWall(tx, ty, el, agentId));
          wallCount++;
        }
      }

      if (hasPath) flags |= TileFlag.HAS_PATH;
      if (pathIsQueue) flags |= TileFlag.PATH_IS_QUEUE;

      // Only walls overlapping the walking level block movement across an edge.
      let wallEdges = 0;
      if (wallCount > 0) {
        const refZ = hasPath ? pathZ : surfaceZ;
        for (let i = 0; i < tile.numElements; i++) {
          const el = tile.getElement(i);
          if (el.type === "wall" && !el.isGhost && el.baseZ < refZ + CLEARANCE_Z && el.clearanceZ > refZ) {
            wallEdges |= 1 << (el.direction & 3);
          }
        }
      }

      enc.push(surfaceZ, slope, waterHeight, flags, pathZ, pathEdges, pathSlopeDir, wallEdges);
    }
  }

  return enc.finish();
}

let observations = new LitterObservations();
export function resetGuestObservations() {
  observations = new LitterObservations();
}

export function readGuestsSummary(): GuestsSummary {
  const guests = map.getAllEntities("guest") as Guest[];
  const feedback = new GuestFeedback();
  let totalInPark = 0;
  let lostCount = 0;
  let hungryCount = 0;
  let thirstyCount = 0;
  let toiletCount = 0;
  let tiredCount = 0;
  let nauseousCount = 0;

  const thoughtMap: Record<string, { type: string; item: number; count: number }> = {};
  const cellMap: Record<string, GuestHeatCell> = {};
  const priorityGuests: SampleGuestInfo[] = [];
  const otherGuests: SampleGuestInfo[] = [];

  for (const g of guests) {
    if (!g.isInPark) {
      continue;
    }
    totalInPark++;
    const thoughts = g.thoughts;
    const needs = guestNeeds(g);
    feedback.add(g.happiness, g.cash, thoughts, needs);
    const reportedLost = thoughts.some(navigationComplaint);
    if (reportedLost) lostCount++;
    if (needs.hungry) hungryCount++;
    if (needs.thirsty) thirstyCount++;
    if (needs.toilet) toiletCount++;
    if (needs.tired) tiredCount++;
    if (needs.nauseous) nauseousCount++;

    const tileX = worldToTile(g.x);
    const tileY = worldToTile(g.y);
    let onOwnedLand = false;
    if (
      g.x >= 0 &&
      g.y >= 0 &&
      tileX >= 0 &&
      tileX < map.size.x &&
      tileY >= 0 &&
      tileY < map.size.y
    ) {
      const tile = map.getTile(tileX, tileY);
      for (let i = 0; i < tile.numElements; i++) {
        const el = tile.getElement(i);
        if (el.type === "surface") {
          onOwnedLand = el.hasOwnership;
          break;
        }
      }
    }

    if (onOwnedLand) {
      const cellX = Math.floor(tileX / HEAT_CELL_TILES);
      const cellY = Math.floor(tileY / HEAT_CELL_TILES);
      const cellKey = `${cellX},${cellY}`;
      if (!cellMap[cellKey]) {
        cellMap[cellKey] = { cellX, cellY, count: 0 };
      }
      const cell = cellMap[cellKey];
      cell.count++;
      if (needs.hungry) cell.hungry = (cell.hungry ?? 0) + 1;
      if (needs.thirsty) cell.thirsty = (cell.thirsty ?? 0) + 1;
      if (reportedLost) cell.navigation = (cell.navigation ?? 0) + 1;
      if (needs.tired || needs.nauseous) cell.needRest = (cell.needRest ?? 0) + 1;
    }

    const firstThought = thoughts[0];
    if (firstThought) {
      const tKey = `${firstThought.type}:${firstThought.item}`;
      if (!thoughtMap[tKey]) {
        thoughtMap[tKey] = {
          type: firstThought.type,
          item: firstThought.item,
          count: 0,
        };
      }
      thoughtMap[tKey].count++;
    }

    if (onOwnedLand && typeof g.id === "number" && (priorityGuests.length < 8 || otherGuests.length < 8)) {
      const sample: SampleGuestInfo = {
        id: g.id,
        name: g.name,
        x: g.x,
        y: g.y,
        z: g.z,
        isLost: reportedLost,
        topThought: firstThought?.type,
      };
      if (reportedLost || needs.hungry || needs.thirsty || needs.toilet || needs.nauseous || needs.tired) {
        if (priorityGuests.length < 8) priorityGuests.push(sample);
      } else if (otherGuests.length < 8) {
        otherGuests.push(sample);
      }
    }
  }

  const topThoughts: GuestThoughtSummary[] = Object.values(thoughtMap)
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const heatCells: GuestHeatCell[] = Object.values(cellMap).sort(
    (a, b) => b.count - a.count,
  );

  const litter = map.getAllEntities("litter");
  const seen = observations.observe(litter, date.ticksElapsed);
  const sampleGuests = [...priorityGuests, ...otherGuests].slice(0, 8);

  return {
    totalInPark,
    retention: feedback.result(),
    lostCount,
    hungryCount,
    thirstyCount,
    toiletCount,
    tiredCount,
    nauseousCount,
    topThoughts,
    litter: litter.map((p, i) => ({
      ...seen[i],
      x: worldToTile(p.x), y: worldToTile(p.y), z: p.z,
      ...(p.litterType === "vomit" || p.litterType === "vomit_alt" ? { vomit: true } : {}),
    })),
    heatCells,
    sampleGuests,
  };
}

function signature(s: Staff) {
  return (
    s.staffType +
    ":" +
    s.patrolArea.tiles
      .map((t) => t.x + "," + t.y)
      .sort()
      .join(";")
  );
}

export function savePatrolMode(id: number, mode: "manual" | "auto" | "roam") {
  const s = map.getEntity(id);
  if (mode !== "auto" && s?.type !== "staff") return false;
  context.getParkStorage().set("patrol_" + id, mode === "auto" ? null : { mode, tiles: signature(s as Staff) });
  return true;
}

export function readStaffSummaries(): StaffSummary[] {
  const staff = map.getAllEntities("staff") as Staff[];
  const out: StaffSummary[] = [];
  for (const s of staff) {
    if (typeof s.id !== "number") continue;
    const saved = context.getParkStorage().get<{ mode: "manual" | "roam"; tiles: string }>("patrol_" + s.id);
    out.push({
      id: s.id,
      name: s.name,
      staffType: s.staffType,
      patrol: s.patrolArea.tiles.map((t) => ({ x: t.x, y: t.y })),
      patrolMode: saved && saved.tiles === signature(s) ? saved.mode : "auto",
      ...(s.staffType === "handyman"
        ? {
            litterSwept: s.litterSwept,
            binsEmptied: s.binsEmptied,
            gardensWatered: s.gardensWatered,
          }
        : {}),
      x: s.x,
      y: s.y,
      z: s.z,
      orders: s.orders,
    });
  }
  return out;
}

export function readResearchSummary(): ResearchSummary {
  const res = park.research;
  const inventedRides: InventedRideInfo[] = [];

  for (const item of res.inventedItems) {
    if (item.type !== "ride") {
      continue;
    }
    try {
      const obj = objectManager.getObject("ride", item.object);
      inventedRides.push({
        category: item.category,
        rideType: item.rideType,
        objectIndex: item.object,
        identifier: obj.identifier,
        legacyIdentifier: obj.legacyIdentifier,
        name: obj.name,
        shopItem: obj.shopItem,
        shopItemSecondary: obj.shopItemSecondary,
      });
    } catch {
      // Skip unloaded/invalid object slots.
    }
  }

  return {
    funding: res.funding,
    priorities: [...res.priorities],
    inventedRides,
  };
}

export function readTrackSegments(types?: number[]): TrackSegmentInfo[] {
  const list =
    Array.isArray(types) && types.length > 0
      ? types
          .map((t) => context.getTrackSegment(t))
          .filter((s): s is TrackSegment => s !== null)
      : context.getAllTrackSegments();

  return list.map((seg) => ({
    type: seg.type,
    onlyAboveGround: seg.onlyAllowedAboveGround,
    onlyUnderwater: seg.onlyAllowedUnderwater,
    beginZ: seg.beginZ,
    endZ: seg.endZ,
    endX: seg.endX,
    endY: seg.endY,
    beginDirection: seg.beginDirection,
    endDirection: seg.endDirection,
    elements: (seg.elements ?? [])
      .filter((e) => Boolean(e))
      .map((e) => ({ x: e.x, y: e.y, z: e.z })),
  }));
}

/** Origin track pieces (`sequence === 0`) on one tile. */
function readTrackPiecesAt(tx: number, ty: number): RideTrackPieceInfo[] {
  const pieces: RideTrackPieceInfo[] = [];
  const tile = map.getTile(tx, ty);
  for (let i = 0; i < tile.numElements; i++) {
    const el = tile.getElement(i);
    if (el.type !== "track" || el.isGhost) continue;
    if (el.sequence !== null && el.sequence !== 0) continue;
    pieces.push({
      rideId: el.ride,
      rideType: el.rideType,
      type: el.trackType,
      x: tileToWorld(tx),
      y: tileToWorld(ty),
      z: el.baseZ,
      direction: el.direction & 3,
      station: el.station,
      hasChain: Boolean(el.hasChainLift),
      brakeSpeed: el.brakeBoosterSpeed ?? 0,
    });
  }
  return pieces;
}

/**
 * Placed track by tile index, for tiles that have any. Scanning the whole map
 * is slow on the game thread, so it is done once and then kept up to date
 * from the same record of executed actions that feeds `map_dirty`.
 */
let trackCache: Record<number, RideTrackPieceInfo[]> = {};
let trackCacheWidth = -1;

function refreshTrackCache(): void {
  const w = map.size.x;
  const h = map.size.y;
  const dirty = takeTrackDirty();
  const resized = trackCacheWidth !== w;
  if (!dirty && !resized) return;

  const rescan = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let ty = Math.max(0, y0); ty <= Math.min(h - 1, y1); ty++) {
      for (let tx = Math.max(0, x0); tx <= Math.min(w - 1, x1); tx++) {
        const pieces = readTrackPiecesAt(tx, ty);
        if (pieces.length > 0) {
          trackCache[ty * w + tx] = pieces;
        } else {
          delete trackCache[ty * w + tx];
        }
      }
    }
  };

  if (resized || !dirty || dirty.full) {
    trackCache = {};
    trackCacheWidth = w;
    rescan(0, 0, w - 1, h - 1);
    return;
  }
  for (const r of dirty.rects) rescan(r.x0, r.y0, r.x1, r.y1);
}

/** Reads all placed origin track pieces (`sequence === 0`) on the map, optionally filtered by `rideId`. */
export function readRideTracks(params: GetRideTracksParams = {}): GetRideTracksResult {
  refreshTrackCache();
  const filterRideId = typeof params.rideId === "number" ? params.rideId : null;
  const pieces: RideTrackPieceInfo[] = [];
  for (const key in trackCache) {
    for (const piece of trackCache[key]!) {
      if (filterRideId === null || piece.rideId === filterRideId) pieces.push(piece);
    }
  }
  return { pieces };
}
