import type { TileXY, ZoneSummary } from "@neuro-coaster/protocol";

/** Side of the square map sectors that zones are made from. */
export const SECTOR_SIZE = 16;

/** Identifies the sector containing a tile. */
export function sectorKey(x: number, y: number): string {
  return `${Math.floor(x / SECTOR_SIZE)},${Math.floor(y / SECTOR_SIZE)}`;
}

export function inZone(p: TileXY, zone: ZoneSummary): boolean {
  return sectorKey(p.x, p.y) === sectorKey(zone.centerX, zone.centerY);
}
