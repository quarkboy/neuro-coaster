import { plantEdits, type PlantCatalog } from "./vegetation.ts";
import {
  ClearableItemFlag,
  LAND_STEP_Z,
  MapSelectType,
  OBJECT_ENTRY_INDEX_NULL,
  tileToWorld,
  type CameraFocusParams,
  type LoadedObjectSummary,
  type TileSummary,
  type TileXY,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import { classifyObject, identifierStem, isStockObject, type ObjectKindRule } from "./object-kinds.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import { hasWater, type TileGrid } from "../world/tile-grid.ts";
import { areaStep, areaStepAtWorld, emptyAreaPlan, type AreaPlan } from "./area-plan.ts";
import type { BuildStep } from "./build-plan.ts";
import { mapCentre } from "./upkeep.ts";

export const TERRAFORM_OPERATIONS = [
  "flatten_for_building",
  "clear_trees",
  "clear_plants",
  "dig_lake",
  "fill_water",
  "raise_hill",
  "paint_ground",
] as const;
export type TerraformOperation = (typeof TERRAFORM_OPERATIONS)[number];

export const GROUND_STYLES = ["grass", "sand", "rock", "dirt", "ice", "checkerboard"] as const;
export type GroundStyle = (typeof GROUND_STYLES)[number];

export interface TerraformPlan extends AreaPlan {
  /** What was done, for the result message. Empty when there is nothing to do. */
  description: string;
}

const SECTOR_HALF_TILES = 8;
/** Most edits one call plans; a large zone takes several calls. */
const MAX_TILE_OPS = 36;
/** Land steps one tile is moved per call when flattening. */
const MAX_STEPS_PER_TILE = 2;
/** Side of the square a hill or lake occupies, and how many land steps it is raised or dug. */
const PATCH_SIZE = 3;
const PATCH_LAND_STEPS = 2;

const GROUND_STYLE_RULES: ReadonlyArray<ObjectKindRule<GroundStyle>> = [
  { kind: "grass", stems: ["grass", "grass_clumps"], words: /\bgrass\b/i },
  { kind: "sand", stems: ["sand", "sand_brown", "sand_red"], words: /\b(sand|desert)\b/i },
  { kind: "rock", stems: ["rock", "martian"], words: /\b(rock|stone)\b/i },
  { kind: "dirt", stems: ["dirt"], words: /\b(dirt|earth|mud)\b/i },
  { kind: "ice", stems: ["ice"], words: /\b(ice|snow)\b/i },
  { kind: "checkerboard", stems: ["chequerboard"], words: /\b(che(ck|qu)er\w*|grid)\b/i },
];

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

/** Counts currently owned, unblocked buildable tiles (and flat subset) inside `zone`. */
export function countZoneBuildableTiles(
  grid: TileGrid,
  zone: ZoneSummary,
): { clearTiles: number; flatTiles: number; drainableTiles: number } {
  const bounds = zoneBounds(zone, grid);
  let clearTiles = 0;
  let flatTiles = 0;
  let drainableTiles = 0;
  for (let y = bounds.minY; y <= bounds.maxY; y++) {
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
      const t = grid.get(x, y);
      if (!t || !t.owned || t.isParkEntrance) continue;
      if (!grid.construction?.landscapeLocked && !isProtectedTile(t) && hasWater(t)) drainableTiles++;
      if (!grid.isClearForBuilding(x, y, false)) continue;
      clearTiles++;
      if (t.slope === 0) flatTiles++;
    }
  }
  return { clearTiles, flatTiles, drainableTiles };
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
          if (!t || isProtectedTile(t) || hasWater(t) || t.hasScenery) {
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

/** The loaded surface for a ground style: the plainest stock one if there is one, else any of that kind. */
function matchSurfaceStyle(surfaces: readonly LoadedObjectSummary[], style: GroundStyle): LoadedObjectSummary | undefined {
  const rule = GROUND_STYLE_RULES.find((r) => r.kind === style)!;
  for (const stem of rule.stems) {
    const stock = surfaces.find((s) => isStockObject(s) && identifierStem(s.identifier) === stem);
    if (stock) return stock;
  }
  return surfaces.find((s) => classifyObject(s, GROUND_STYLE_RULES) === style);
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
    plantFocus?: TileXY;
    plants?: PlantCatalog;
  },
): TerraformPlan {
  if (grid.construction?.landscapeLocked && opts.operation !== "clear_trees" && opts.operation !== "clear_plants") {
    return nothing("Terrain", mapCentre(grid), "This scenario forbids landscaping.");
  }
  const zone = world.analysis.zones.find((z) => z.id === opts.zoneId);
  if (!zone) {
    return nothing(`Zone #${opts.zoneId}`, mapCentre(grid), `Zone #${opts.zoneId} does not exist.`);
  }

  const bounds = zoneBounds(zone, grid);
  const focus = { x: tileToWorld(zone.centerX), y: tileToWorld(zone.centerY) };
  const label = `Zone #${zone.id} (${zone.name})`;
  const zoneTiles: TileSummary[] = [];
  for (let y = bounds.minY; y <= bounds.maxY; y++) {
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
      const t = grid.get(x, y);
      if (t && t.owned) zoneTiles.push(t);
    }
  }
  const plan = (p: { steps: BuildStep[]; followUpSteps?: BuildStep[]; tiles: TileXY[]; description: string; focus?: CameraFocusParams }): TerraformPlan => ({
    steps: p.steps,
    followUpSteps: p.followUpSteps ?? [],
    groupSize: 1,
    focus: p.focus ?? focus,
    tiles: p.tiles,
    label,
    description: p.description,
  });
  const at = (t: TileSummary): TileXY => ({ x: t.x, y: t.y });

  switch (opts.operation) {
    case "clear_plants":
    case "clear_trees": {
      const patch = opts.plantFocus;
      if (patch || opts.operation === "clear_plants") {
        if (patch && !zoneTiles.some(t => t.x === patch.x && t.y === patch.y))
          return nothing(label, focus, "Choose an owned tile within the requested zone.");
        const distance = (p: TileXY) => patch ? Math.max(Math.abs(p.x - patch.x), Math.abs(p.y - patch.y)) : 0;
        const inside = (p: TileXY) => p.x >= bounds.minX && p.x <= bounds.maxX &&
          p.y >= bounds.minY && p.y <= bounds.maxY && distance(p) <= 3;
        const candidates = opts.plants ? plantEdits(grid,opts.plants).filter(edit =>
          patch ? edit.points.some(inside) : inside(edit.step.tile!)) : [];
        const nearest = (e: typeof candidates[number]) => Math.min(...e.points.map(distance));
        candidates.sort((a,b) => nearest(a) - nearest(b));
        const firstTree = candidates.find(e => e.step.call.clearLargeTree);
        const edits = patch ? candidates.filter(e => !e.step.call.clearLargeTree || e === firstTree).slice(0,MAX_TILE_OPS) : candidates;
        if (!edits.length) return nothing(label,focus,"No eligible vegetation in this area.");
        return plan({ steps:edits.map(e => e.step), tiles:edits.flatMap(e => e.points),
          description:`Vegetation clearance in ${label} (${edits.length} eligible edits)` });
      }
      const target = zoneTiles.filter(t => !isProtectedTile(t) && t.hasSmallScenery).slice(0,MAX_TILE_OPS);
      if (!target.length) return nothing(label, focus, `No clearable trees/small scenery found in ${label}.`);
      const steps = target.map((t) => {
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        return areaStep("demolish", at(t), {
          action: "clearscenery",
          args: { x1: wx, y1: wy, x2: wx, y2: wy, itemsToClear: ClearableItemFlag.SMALL_SCENERY },
        });
      });
      return plan({ steps, tiles: target.map(at), description: `Cleared small scenery on ${target.length} tile(s) in ${label}` });
    }
    case "flatten_for_building": {
      const dryClear = zoneTiles.filter((t) => !isProtectedTile(t) && !hasWater(t) && !t.hasScenery);
      if (dryClear.length === 0) return nothing(label, focus, `No dry clearable tiles found in ${label}.`);

      // Level towards the most common height.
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

      const steps: BuildStep[] = [];
      const tiles: TileXY[] = [];
      for (const t of dryClear) {
        if (steps.length >= MAX_TILE_OPS) break;
        const diff = targetZ - t.surfaceZ;
        if (Math.abs(diff) < LAND_STEP_Z) continue;
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        const count = Math.min(MAX_STEPS_PER_TILE, Math.floor(Math.abs(diff) / LAND_STEP_Z));
        const action = diff > 0 ? "landraise" : "landlower";
        for (let i = 0; i < count && steps.length < MAX_TILE_OPS; i++) {
          steps.push(
            areaStep("terrain", at(t), {
              action,
              args: { x: wx, y: wy, x1: wx, y1: wy, x2: wx, y2: wy, selectionType: MapSelectType.FULL },
            }),
          );
        }
        tiles.push(at(t));
      }
      if (steps.length === 0) return nothing(label, focus, `${label} is already flat at Z=${targetZ}.`);
      return plan({ steps, tiles, description: `Leveled ${tiles.length} tile(s) toward Z=${targetZ} in ${label}` });
    }

    case "raise_hill":
    case "dig_lake": {
      const patch = findClearPatch(grid, bounds, PATCH_SIZE, { x: zone.centerX, y: zone.centerY });
      if (!patch) {
        return nothing(label, focus, `No open ${PATCH_SIZE}x${PATCH_SIZE} patch available for ${opts.operation} in ${label}.`);
      }
      const x1 = tileToWorld(patch.x0);
      const y1 = tileToWorld(patch.y0);
      const x2 = tileToWorld(patch.x1);
      const y2 = tileToWorld(patch.y1);
      const mx = Math.floor((x1 + x2) / 2);
      const my = Math.floor((y1 + y2) / 2);
      const digging = opts.operation === "dig_lake";
      const move = (): BuildStep =>
        areaStepAtWorld("terrain", mx, my, {
          action: digging ? "landlower" : "landraise",
          args: { x: mx, y: my, x1, y1, x2, y2, selectionType: MapSelectType.FULL },
        });
      return plan({
        steps: Array.from({ length: PATCH_LAND_STEPS }, move),
        followUpSteps: digging
          ? [areaStepAtWorld("water", mx, my, { action: "waterraise", args: { x1, y1, x2, y2 } })]
          : [],
        focus: { x: mx, y: my },
        tiles: patch.tiles,
        description: digging
          ? `Dug and flooded a ${PATCH_SIZE}x${PATCH_SIZE} lake in ${label}`
          : `Raised a ${PATCH_SIZE}x${PATCH_SIZE} hill in ${label}`,
      });
    }

    case "fill_water": {
      const waterTiles = zoneTiles
        .filter((t) => !isProtectedTile(t) && hasWater(t))
        .slice(0, MAX_TILE_OPS);
      if (waterTiles.length === 0) return nothing(label, focus, `No drainable water tiles found in ${label}.`);
      const steps = waterTiles.map((t) => {
        const wx = tileToWorld(t.x);
        const wy = tileToWorld(t.y);
        return areaStep("water", at(t), { action: "waterlower", args: { x1: wx, y1: wy, x2: wx, y2: wy } });
      });
      return plan({
        steps,
        tiles: waterTiles.map(at),
        description: `Drained/filled water on ${waterTiles.length} tile(s) in ${label}`,
      });
    }

    case "paint_ground": {
      const style = opts.groundStyle ?? "grass";
      const surfaceObj = matchSurfaceStyle(terrainSurfaces, style);
      if (!surfaceObj) return nothing(label, focus, `Terrain surface style "${style}" is not loaded in this park.`);
      const paint = areaStep("paint", { x: zone.centerX, y: zone.centerY }, {
        action: "surfacesetstyle",
        args: {
          x1: tileToWorld(bounds.minX),
          y1: tileToWorld(bounds.minY),
          x2: tileToWorld(bounds.maxX),
          y2: tileToWorld(bounds.maxY),
          surfaceStyle: surfaceObj.index,
          edgeStyle: OBJECT_ENTRY_INDEX_NULL,
          surfaceColour1: 0,
          edgeColour1: 0,
        },
      });
      return plan({
        steps: [paint],
        tiles: zoneTiles.map(at),
        description: `Painted ground (${surfaceObj.name}) across ${label}`,
      });
    }
  }
}

function nothing(label: string, focus: CameraFocusParams, missingReason: string): TerraformPlan {
  return { ...emptyAreaPlan(label, focus, missingReason), description: "" };
}
