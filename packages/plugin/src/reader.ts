import {
  PROTOCOL_VERSION,
  type GetMapTilesParams,
  type GetMapTilesResult,
  type GuestHeatCell,
  type GuestsSummary,
  type GuestThoughtSummary,
  type InventedRideInfo,
  type LoadedObjectSummary,
  type ParkSnapshot,
  type PingResult,
  type QueryObjectType,
  type ResearchSummary,
  type RideSummary,
  type SampleGuestInfo,
  type StaffSummary,
  type TileSummary,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";

export const PLUGIN_VERSION = "0.1.0";

export function hasGuiUi(): boolean {
  return typeof ui !== "undefined";
}

export function readPingResult(): PingResult {
  return {
    protocolVersion: PROTOCOL_VERSION,
    pluginVersion: PLUGIN_VERSION,
    apiVersion: context.apiVersion,
    hasUi: hasGuiUi(),
    gameMode: context.mode,
    gameSpeed: context.gameSpeed,
    paused: context.paused,
    parkName: park.name,
  };
}

export function readParkSnapshot(pluginTicks: number): ParkSnapshot {
  const obj = scenario.objective;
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
    cash: park.cash,
    bankLoan: park.bankLoan,
    maxBankLoan: park.maxBankLoan,
    parkValue: park.value,
    companyValue: park.companyValue,
    rating: park.rating,
    guests: park.guests,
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
    },
    weather: {
      climate: climate.type,
      current: climate.current.weather,
      temperature: climate.current.temperature,
      future: climate.future.weather,
    },
    rideCount: map.rides.length,
    pluginTicks,
  };
}

export function readRideSummaries(): RideSummary[] {
  return map.rides.map((ride) => ({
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
    stations: ride.stations
      .filter((st) => Boolean(st && st.start))
      .map((st) => ({
        x: st.start.x,
        y: st.start.y,
        z: st.start.z,
        hasEntrance: Boolean(st.entrance && st.entrance.x >= 0),
        hasExit: Boolean(st.exit && st.exit.x >= 0),
      })),
  }));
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
    }
    return base;
  });
}

export function readMapTiles(params: GetMapTilesParams): GetMapTilesResult {
  const mapWidth = map.size.x;
  const mapHeight = map.size.y;
  const x0 = Math.max(0, Math.min(mapWidth - 1, params.x0 ?? 0));
  const y0 = Math.max(0, Math.min(mapHeight - 1, params.y0 ?? 0));
  const width = Math.max(0, Math.min(mapWidth - x0, params.width ?? mapWidth - x0));
  const height = Math.max(0, Math.min(mapHeight - y0, params.height ?? mapHeight - y0));

  const tiles: TileSummary[] = [];
  for (let ty = y0; ty < y0 + height; ty++) {
    for (let tx = x0; tx < x0 + width; tx++) {
      const tile = map.getTile(tx, ty);
      let surfaceZ = 0;
      let slope = 0;
      let waterHeight = 0;
      let owned = false;
      let hasRights = false;
      let hasPath = false;
      let pathZ = 0;
      let pathIsQueue = false;
      let pathSlopeDir: number | null = null;
      let pathEdges = 0;
      let hasTrack = false;
      let hasScenery = false;
      let hasEntrance = false;
      let isParkEntrance = false;
      const walls: Array<{ direction: number; baseZ: number; clearanceZ: number }> = [];

      for (let i = 0; i < tile.numElements; i++) {
        const el = tile.getElement(i);
        if (el.isGhost) {
          continue;
        }
        if (el.type === "surface") {
          surfaceZ = el.baseZ;
          slope = el.slope;
          waterHeight = el.waterHeight;
          owned = el.hasOwnership;
          hasRights = el.hasConstructionRights;
        } else if (el.type === "footpath") {
          // Prefer surface/lowest path if stacked; keep first non-ghost path.
          if (!hasPath || el.baseZ < pathZ) {
            hasPath = true;
            pathZ = el.baseZ;
            pathIsQueue = el.isQueue;
            pathSlopeDir = el.slopeDirection;
            pathEdges = el.edges;
          }
        } else if (el.type === "track") {
          hasTrack = true;
        } else if (el.type === "small_scenery" || el.type === "large_scenery") {
          hasScenery = true;
        } else if (el.type === "entrance") {
          hasEntrance = true;
          if (el.object === 2) {
            isParkEntrance = true;
          }
        } else if (el.type === "wall") {
          walls.push({
            direction: el.direction,
            baseZ: el.baseZ,
            clearanceZ: el.clearanceZ,
          });
        }
      }

      const refZ = hasPath ? pathZ : surfaceZ;
      let wallEdges = 0;
      for (const w of walls) {
        if (w.baseZ < refZ + 32 && w.clearanceZ > refZ) {
          wallEdges |= 1 << (w.direction & 3);
        }
      }

      tiles.push({
        x: tx,
        y: ty,
        surfaceZ,
        slope,
        waterHeight,
        owned,
        hasRights,
        hasPath,
        pathZ,
        pathIsQueue,
        pathSlopeDir,
        pathEdges,
        hasTrack,
        hasScenery,
        hasEntrance,
        ...(wallEdges !== 0 ? { wallEdges } : {}),
        ...(isParkEntrance ? { isParkEntrance: true } : {}),
      });
    }
  }

  return { mapWidth, mapHeight, x0, y0, width, height, tiles };
}

export function readGuestsSummary(): GuestsSummary {
  const guests = map.getAllEntities("guest") as Guest[];
  let totalInPark = 0;
  let lostCount = 0;
  let hungryCount = 0;
  let thirstyCount = 0;
  let toiletCount = 0;
  let tiredCount = 0;
  let nauseousCount = 0;

  const thoughtMap: Record<string, { type: string; item: number; count: number }> = {};
  const cellMap: Record<string, { cellX: number; cellY: number; count: number }> = {};
  const priorityGuests: SampleGuestInfo[] = [];
  const otherGuests: SampleGuestInfo[] = [];

  for (const g of guests) {
    if (!g.isInPark) {
      continue;
    }
    totalInPark++;
    const isActuallyLost = (g.getFlag("leavingPark") && g.isLost) || g.getFlag("lost");
    if (isActuallyLost) lostCount++;
    if (g.hunger < 80) hungryCount++;
    if (g.thirst < 80) thirstyCount++;
    if (g.toilet > 170) toiletCount++;
    if (g.energy < 80) tiredCount++;
    if (g.nausea > 150) nauseousCount++;

    const tileX = Math.floor(g.x / 32);
    const tileY = Math.floor(g.y / 32);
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
      const cellX = Math.floor(tileX / 8);
      const cellY = Math.floor(tileY / 8);
      const cellKey = `${cellX},${cellY}`;
      if (!cellMap[cellKey]) {
        cellMap[cellKey] = { cellX, cellY, count: 0 };
      }
      cellMap[cellKey].count++;
    }

    const firstThought = g.thoughts[0];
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
        isLost: isActuallyLost,
        topThought: firstThought?.type,
      };
      if (isActuallyLost || g.hunger < 80 || g.thirst < 80 || g.toilet > 170 || g.nausea > 150) {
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

  const sampleGuests = [...priorityGuests, ...otherGuests].slice(0, 8);

  return {
    totalInPark,
    lostCount,
    hungryCount,
    thirstyCount,
    toiletCount,
    tiredCount,
    nauseousCount,
    topThoughts,
    heatCells,
    sampleGuests,
  };
}

export function readStaffSummaries(): StaffSummary[] {
  const staff = map.getAllEntities("staff") as Staff[];
  const out: StaffSummary[] = [];
  for (const s of staff) {
    if (typeof s.id !== "number") continue;
    out.push({
      id: s.id,
      name: s.name,
      staffType: s.staffType,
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
