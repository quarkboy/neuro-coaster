import {
  ClearableItemFlag,
  isLargeTree,
  rotateXY,
  tileKey,
  tileToWorld,
  type LoadedObjectSummary,
  type TileXY,
  type TileSummary,
} from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import { areaStep } from "./area-plan.ts";
import type { BuildStep } from "./build-plan.ts";
import { sceneryRole } from "./scenery-roles.ts";

export interface PlantEdit {
  step: BuildStep;
  points: TileXY[];
}
export type PlantCatalog = { smallScenery: LoadedObjectSummary[]; features: LoadedObjectSummary[] };
const key = (p: TileXY) => tileKey(p.x, p.y);
const protectedTile = (t: TileSummary) =>
  !t.owned ||
  t.hasPath ||
  t.hasTrack ||
  t.isParkEntrance ||
  t.hasEntrance ||
  t.wallEdges ||
  t.decoration ||
  t.decorations?.length;

export function plantEdits(grid: TileGrid, catalog: PlantCatalog, reserved = new Set<string>()): PlantEdit[] {
  const plants = new Set(catalog.smallScenery.filter((o) => sceneryRole(o) === "plant").map((o) => o.index));
  const trees = new Map(
    catalog.features.filter((o) => o.type === "large_scenery" && isLargeTree(o.identifier)).map((o) => [o.index, o]),
  );
  const edits: PlantEdit[] = [];
  for (let y = 0; y < grid.height; y++)
    for (let x = 0; x < grid.width; x++) {
      const t = grid.get(x, y);
      if (!t || protectedTile(t) || reserved.has(key(t))) continue;
      // A single brush click removes all quarters and stacked small items.
      if (
        t.hasSmallScenery &&
        t.smallSceneryIndices?.length &&
        t.smallSceneryIndices.every((i) => plants.has(i)) &&
        !t.features?.length &&
        !t.spans?.some((s) => s.kind !== "small_scenery")
      ) {
        const wx = tileToWorld(x),
          wy = tileToWorld(y);
        edits.push({
          points: [{ x, y }],
          step: areaStep(
            "demolish",
            { x, y },
            {
              action: "clearscenery",
              args: { x1: wx, y1: wy, x2: wx, y2: wy, itemsToClear: ClearableItemFlag.SMALL_SCENERY },
            },
          ),
        });
      }
      for (const f of t.features ?? []) {
        if (f.type !== "large_scenery" || f.owned || f.bannerId != null) continue;
        const offsets = trees.get(f.object)?.footprint;
        if (!offsets?.length) continue;
        const points = offsets.map((p) => {
          const off = rotateXY(p.x / 32, p.y / 32, f.direction);
          return { x: f.x + off.x, y: f.y + off.y };
        });
        if (
          points.some((p) => {
            const part = grid.get(p.x, p.y);
            return (
              !part ||
              protectedTile(part) ||
              reserved.has(key(p)) ||
              part.hasSmallScenery ||
              part.features?.some((other) => other !== f) ||
              (part.spans?.length && (part.spans.length !== 1 || part.spans[0]?.kind !== "large_scenery"))
            );
          })
        )
          continue;
        edits.push({
          points,
          step: areaStep(
            "demolish",
            { x, y },
            {
              action: "largesceneryremove",
              expectedFeature: f,
              clearLargeTree: true,
              args: { x: tileToWorld(x), y: tileToWorld(y), z: f.z, direction: f.direction, tileIndex: 0 },
            },
            f.z,
          ),
        });
      }
    }
  return edits;
}

/** Hypothetical map only. A tree spanning several tiles costs one removal. */
export function plantFreeGrid(grid: TileGrid, edits: PlantEdit[]) {
  const preview = grid.withSimulatedPaths([]);
  const byTile = new Map<string, PlantEdit>();
  for (const edit of edits)
    for (const p of edit.points) {
      const t = preview.get(p.x, p.y)!;
      byTile.set(key(p), edit);
      t.hasScenery = false;
      t.hasSmallScenery = false;
      t.smallSceneryIndices = [];
      t.features = [];
      t.spans = [];
    }
  return { grid: preview, byTile };
}

export function neededPlants(byTile: Map<string, PlantEdit>, tiles: readonly TileXY[]) {
  const selected = new Set<PlantEdit>();
  for (const p of tiles) {
    const edit = byTile.get(key(p));
    if (edit) selected.add(edit);
  }
  return [...selected];
}
