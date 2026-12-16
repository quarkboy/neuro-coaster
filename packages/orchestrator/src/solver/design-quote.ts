import { LAND_STEP_Z, type CoasterRideSpec } from "@neuro-coaster/protocol";
import type { TileGrid } from "../world/tile-grid.ts";
import type { WalkedPiece } from "./track-walker.ts";

/** TrackPlaceAction checks each sequence against its own ground level.
 * Undefined means an older engine supplied no prices. Null rejects the site. */
export function quoteDesign(grid: TileGrid, pieces: WalkedPiece[], elements: readonly {type:number}[],
  spec: CoasterRideSpec): number | null | undefined {
  let cost = 0;
  let priced = spec.supportPrice !== undefined;
  for (const [i, piece] of pieces.entries()) {
    const data = spec.construction?.[elements[i]!.type];
    if (!data || data.length !== piece.tiles.length + 1) priced = false;
    cost += data?.[0] ?? 0;
    for (const [sequence, tile] of piece.tiles.entries()) {
      const cell = grid.get(tile.x, tile.y);
      if (!cell) return null;
      const clearance = tile.lowZ + (data?.[sequence + 1] ?? tile.highZ - tile.lowZ);
      if (Math.floor((clearance - cell.surfaceZ) / LAND_STEP_Z) > spec.maxHeight) return null;
      const rise = tile.lowZ - cell.surfaceZ;
      cost += (rise < 0 ? 5 : Math.floor(rise / LAND_STEP_Z)) * (spec.supportPrice ?? 0);
    }
  }
  return priced ? cost : undefined;
}
