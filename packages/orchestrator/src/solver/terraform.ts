import {
  ClearableItemFlag,
  LAND_STEP_Z,
  MapSelectType,
  OBJECT_ENTRY_INDEX_NULL,
  tileToWorld,
  type CameraFocusParams,
  type EngineActionCall,
  type LoadedObjectSummary,
  type TileSummary,
  type TileXY,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../director/presenter.ts";
import type { TileGrid } from "../world/tile-grid.ts";

export const TERRAFORM_OPERATIONS = [
  "flatten_for_building",
  "clear_trees",
  "dig_lake",
  "fill_water",
  "raise_hill",
  "paint_ground",
] as const;
export type TerraformOperation = (typeof TERRAFORM_OPERATIONS)[number];

export const GROUND_STYLES = ["grass", "sand", "rock", "dirt", "ice", "checkerboard"] as const;
export type GroundStyle = (typeof GROUND_STYLES)[number];

export interface TerraformPlan {
  /** Primary calls that can be dry-run immediately against current terrain. */
  calls: EngineActionCall[];
  /** Follow-up calls executed only after primary calls succeed (e.g., `waterraise` after `landlower`). */
  followUpCalls: EngineActionCall[];
  focus: CameraFocusParams;
  tiles: TileXY[];
  zoneLabel: string;
  description: string;
  missingReason?: string;
}

const SECTOR_HALF_TILES = 8;
const MAX_TILE_OPS = 36;

const GROUND_STYLE_PATTERNS: Record<GroundStyle, RegExp> = {
  grass: /grass/i,
  sand: /sand|desert/i,
  rock: /rock|martian|red/i,
  dirt: /dirt|earth/i,
  ice: /ice|snow/i,
  checkerboard: /check|grid/i,
};

function zoneBounds(
  zone: ZoneSummary,
  grid: TileGrid,
): { minX: number; maxX: number; minY: number; maxY: number } {
  return {
    minX: Math.max(1, zone.centerX - SECTOR_HALF_TILES),
    maxX: Math.min(grid.width - 2, zone.centerX + SECTOR_HALF_TILES - 1),
    minY: Math.max(1, zone.centerY - SECTOR_HALF_TILES),
    maxY: Math.min(grid.height - 2, zone.centerY + SECTOR_HALF_TILES - 1),
  };
}

function isProtectedTile(t: TileSummary): boolean {
  return !t.owned || t.isParkEntrance || t.hasPath || t.hasTrack || t.hasEntrance;
}

function findClearPatch(
  grid: TileGrid,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  size: number,
  center: TileXY,
): { x0: number; y0: number; x1: number; y1: number; tiles: TileXY[] } | null {
  let bestPatch: { x0: number; y0: number; x1: number; y1: number; tiles: TileXY[]; dist: number } | null = null;

  for (let y0 = bounds.minY; y0 + size - 1 <= bounds.maxY; y0++) {
    for (let x0 = bounds.minX; x0 + size - 1 <= bounds.maxX; x0++) {
      let ok = true;
      let refZ: number | null = null;
      const tiles: TileXY[] = [];
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const t = grid.get(x0 + dx, y0 + dy);
          if (!t || isProtectedTile(t) || t.waterHeight > 0 || t.hasScenery) {
            ok = false;
            break;
          }
          if (refZ === null) refZ = t.surfaceZ;
          else if (Math.abs(t.surfaceZ - refZ) > LAND_STEP_Z) {
            ok = false;
            break;
          }
          tiles.push({ x: t.x, y: t.y });
        }
      }
      if (!ok) continue;
      const cx = x0 + Math.floor(size / 2);
      const cy = y0 + Math.floor(size / 2);
      const dist = Math.abs(cx - center.x) + Math.abs(cy - center.y);
      if (!bestPatch || dist < bestPatch.dist) {
        bestPatch = { x0, y0, x1: x0 + size - 1, y1: y0 + size - 1, tiles, dist };
      }
    }
  }

  return bestPatch;
}

function matchSurfaceStyle(surfaces: readonly LoadedObjectSummary[], style: GroundStyle): LoadedObjectSummary | undefined {
  const re = GROUND_STYLE_PATTERNS[style];
  return surfaces.find((s) => re.test(`${s.name} ${s.identifier} ${s.legacyIdentifier ?? ""}`));
}

/**
 * Plans macro zone-level terraforming or landscaping actions while strictly
 * protecting owned tracks, footpaths, and ride/park entrances.
 */
export function planTerraformZone(
  grid: TileGrid,
  terrainSurfaces: readonly LoadedObjectSummary[],
  world: DirectorWorldView,
  opts: {
    zoneId: number;
    operation: TerraformOperation;
    groundStyle?: GroundStyle;
  },
): TerraformPlan {
  const zone = world.analysis.zones.find((z) => z.id === opts.zoneId);
  if (!zone) {
    return {
      calls: [],
      followUpCalls: [],
      focus: { x: tileToWorld(Math.floor(grid.width / 2)), y: tileToWorld(Math.floor(grid.height / 2)) },
      tiles: [],
      zoneLabel: `Zone #${opts.zoneId}`,
      description: "",
      missingReason: `Zone #${opts.zoneId} does not exist.`,
    };
  }

  const bounds = zoneBounds(zone, grid);
  const focus = { x: tileToWorld(zone.centerX), y: tileToWorld(zone.centerY) };
  const zoneLabel = `Zone #${zone.id} (${zone.name})`;
  const zoneTiles: TileSummary[] = [];
  for (let y = bounds.minY; y <= bounds.maxY; y++) {
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
      const t = grid.get(x, y);
      if (t && t.owned) zoneTiles.push(t);
    }
  }

  switch (opts.operation) {
    case "clear_trees": {
      const target = zoneTiles.filter((t) => !isProtectedTile(t) && t.hasScenery).slice(0, MAX_TILE_OPS);
      const calls: EngineActionCall[] = target.map((t) => {
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        return {
          action: "clearscenery",
          args: { x1: wx, y1: wy, x2: wx, y2: wy, itemsToClear: ClearableItemFlag.SMALL_SCENERY },
        };
      });
      return {
        calls,
        followUpCalls: [],
        focus,
        tiles: target.map((t) => ({ x: t.x, y: t.y })),
        zoneLabel,
        description: `Cleared small scenery on ${target.length} tile(s) in ${zoneLabel}`,
        ...(calls.length === 0 ? { missingReason: `No clearable trees/small scenery found in ${zoneLabel}.` } : {}),
      };
    }

    case "flatten_for_building": {
      const dryClear = zoneTiles.filter((t) => !isProtectedTile(t) && t.waterHeight === 0 && !t.hasScenery);
      if (dryClear.length === 0) {
        return {
          calls: [],
          followUpCalls: [],
          focus,
          tiles: [],
          zoneLabel,
          description: "",
          missingReason: `No dry clearable tiles found in ${zoneLabel}.`,
        };
      }
      // Compute dominant surfaceZ mode
      const freq = new Map<number, number>();
      for (const t of dryClear) {
        freq.set(t.surfaceZ, (freq.get(t.surfaceZ) ?? 0) + 1);
      }
      let targetZ = dryClear[0]!.surfaceZ;
      let bestFreq = -1;
      for (const [z, count] of freq) {
        if (count > bestFreq) {
          bestFreq = count;
          targetZ = z;
        }
      }

      const calls: EngineActionCall[] = [];
      const tiles: TileXY[] = [];
      for (const t of dryClear) {
        if (calls.length >= MAX_TILE_OPS) break;
        const diff = targetZ - t.surfaceZ;
        if (Math.abs(diff) < LAND_STEP_Z) continue;
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        const steps = Math.min(2, Math.floor(Math.abs(diff) / LAND_STEP_Z));
        const action = diff > 0 ? "landraise" : "landlower";
        for (let s = 0; s < steps && calls.length < MAX_TILE_OPS; s++) {
          calls.push({
            action,
            args: { x: wx, y: wy, x1: wx, y1: wy, x2: wx, y2: wy, selectionType: MapSelectType.FULL },
          });
        }
        tiles.push({ x: t.x, y: t.y });
      }
      return {
        calls,
        followUpCalls: [],
        focus,
        tiles,
        zoneLabel,
        description: `Leveled ${tiles.length} tile(s) toward Z=${targetZ} in ${zoneLabel}`,
        ...(calls.length === 0 ? { missingReason: `${zoneLabel} is already flat at Z=${targetZ}.` } : {}),
      };
    }

    case "raise_hill": {
      const patch = findClearPatch(grid, bounds, 3, { x: zone.centerX, y: zone.centerY });
      if (!patch) {
        return {
          calls: [],
          followUpCalls: [],
          focus,
          tiles: [],
          zoneLabel,
          description: "",
          missingReason: `No open 3x3 patch available for raise_hill in ${zoneLabel}.`,
        };
      }
      const x1 = tileToWorld(patch.x0);
      const y1 = tileToWorld(patch.y0);
      const x2 = tileToWorld(patch.x1);
      const y2 = tileToWorld(patch.y1);
      const mx = Math.floor((x1 + x2) / 2);
      const my = Math.floor((y1 + y2) / 2);
      return {
        calls: [
          { action: "landraise", args: { x: mx, y: my, x1, y1, x2, y2, selectionType: MapSelectType.FULL } },
          { action: "landraise", args: { x: mx, y: my, x1, y1, x2, y2, selectionType: MapSelectType.FULL } },
        ],
        followUpCalls: [],
        focus: { x: mx, y: my },
        tiles: patch.tiles,
        zoneLabel,
        description: `Raised a 3x3 hill in ${zoneLabel}`,
      };
    }

    case "dig_lake": {
      const patch = findClearPatch(grid, bounds, 3, { x: zone.centerX, y: zone.centerY });
      if (!patch) {
        return {
          calls: [],
          followUpCalls: [],
          focus,
          tiles: [],
          zoneLabel,
          description: "",
          missingReason: `No open 3x3 patch available for dig_lake in ${zoneLabel}.`,
        };
      }
      const x1 = tileToWorld(patch.x0);
      const y1 = tileToWorld(patch.y0);
      const x2 = tileToWorld(patch.x1);
      const y2 = tileToWorld(patch.y1);
      const mx = Math.floor((x1 + x2) / 2);
      const my = Math.floor((y1 + y2) / 2);
      return {
        calls: [
          { action: "landlower", args: { x: mx, y: my, x1, y1, x2, y2, selectionType: MapSelectType.FULL } },
          { action: "landlower", args: { x: mx, y: my, x1, y1, x2, y2, selectionType: MapSelectType.FULL } },
        ],
        followUpCalls: [{ action: "waterraise", args: { x1, y1, x2, y2 } }],
        focus: { x: mx, y: my },
        tiles: patch.tiles,
        zoneLabel,
        description: `Dug and flooded a 3x3 lake in ${zoneLabel}`,
      };
    }

    case "fill_water": {
      const waterTiles = zoneTiles.filter((t) => !isProtectedTile(t) && t.waterHeight > t.surfaceZ).slice(0, MAX_TILE_OPS);
      const calls: EngineActionCall[] = waterTiles.map((t) => {
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        return { action: "waterlower", args: { x1: wx, y1: wy, x2: wx, y2: wy } };
      });
      return {
        calls,
        followUpCalls: [],
        focus,
        tiles: waterTiles.map((t) => ({ x: t.x, y: t.y })),
        zoneLabel,
        description: `Drained/filled water on ${waterTiles.length} tile(s) in ${zoneLabel}`,
        ...(calls.length === 0 ? { missingReason: `No drainable water tiles found in ${zoneLabel}.` } : {}),
      };
    }

    case "paint_ground": {
      const style = opts.groundStyle ?? "grass";
      const surfaceObj = matchSurfaceStyle(terrainSurfaces, style);
      if (!surfaceObj) {
        return {
          calls: [],
          followUpCalls: [],
          focus,
          tiles: [],
          zoneLabel,
          description: "",
          missingReason: `Terrain surface style "${style}" is not loaded in this park.`,
        };
      }
      const x1 = tileToWorld(bounds.minX);
      const y1 = tileToWorld(bounds.minY);
      const x2 = tileToWorld(bounds.maxX);
      const y2 = tileToWorld(bounds.maxY);
      return {
        calls: [
          {
            action: "surfacesetstyle",
            args: {
              x1,
              y1,
              x2,
              y2,
              surfaceStyle: surfaceObj.index,
              edgeStyle: OBJECT_ENTRY_INDEX_NULL,
              surfaceColour1: 0,
              edgeColour1: 0,
            },
          },
        ],
        followUpCalls: [],
        focus,
        tiles: zoneTiles.map((t) => ({ x: t.x, y: t.y })),
        zoneLabel,
        description: `Painted ground (${surfaceObj.name}) across ${zoneLabel}`,
      };
    }
  }
}
