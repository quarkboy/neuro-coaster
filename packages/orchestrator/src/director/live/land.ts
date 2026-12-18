import { CLEARANCE_Z, DIR_DELTAS, decodeMapTiles, tileToWorld, type TileSummary } from "@neuro-coaster/protocol";
import type { TileGrid } from "../../world/tile-grid.ts";
import { formatDollars } from "../currency.ts";
import type { LiveContext } from "./context.ts";
import type { ActionExecutionFeedback } from "../engine.ts";

export interface LandRequest {
  action: "survey" | "buy" | "cancel";
  quote?: number;
  cap?: number;
  near?: { x: number; y: number };
}
type Kind = "land" | "rights";
interface Parcel {
  kind: Kind;
  x: number;
  y: number;
  size: number;
  price: number;
  distance: number;
  water: number;
  relief: number;
}

function available(t: TileSummary, kind: Kind): boolean {
  return !t.owned && !t.isParkEntrance && !!(kind === "land" ? t.landForSale : !t.hasRights && t.rightsForSale);
}

/** Distance to a usable midway, including across gaps outside today's boundary. */
function pathDistances(grid: TileGrid) {
  const d = new Int32Array(grid.width * grid.height).fill(-1);
  const queue = grid.getReachablePathTiles().filter(t => grid.permits(t, t.pathZ, t.pathZ + CLEARANCE_Z)).map(t => t.y * grid.width + t.x);
  const needsPath = !queue.length;
  if (needsPath) for (const g of grid.gateStarts()) queue.push(g.y * grid.width + g.x);
  for (const i of queue) d[i] = 0;
  for (let j = 0; j < queue.length; j++) {
    const i = queue[j]!;
    for (const n of [i - grid.width, i + grid.width, i - 1, i + 1]) {
      if (d[n] !== -1 || Math.abs(n % grid.width - i % grid.width) > 1) continue;
      d[n] = d[i]! + 1;
      queue.push(n);
    }
  }
  return { distances: d, startAtGate: needsPath && queue.length > 0 };
}

export function surveyLand(grid: TileGrid, near?: LandRequest["near"]) {
  const rules = grid.construction;
  const { distances, startAtGate } = pathDistances(grid);
  const best = new Map<string, Parcel & { score: number }>();
  let dry = 0, water = 0, rights = 0, hills = 0, remoteLand = false;
  for (let y = 1; y < grid.height - 1; y++) for (let x = 1; x < grid.width - 1; x++) {
    const t = grid.get(x, y);
    if (!t) continue;
    const d = distances[y * grid.width + x]!;
    if (d < 0) continue;
    const distance = near ? Math.abs(x - near.x) + Math.abs(y - near.y) : 0;
    if (d <= 8 && distance <= 16) {
      if (t.owned && t.waterHeight) water++;
      else if (grid.isClearForBuilding(x, y, false)) t.slope ? hills++ : dry++;
      if (!t.owned && t.hasRights) rights++;
    }
    if (!rules || t.owned || !(t.landForSale || t.rightsForSale)) continue;
    for (const kind of ["land", "rights"] as const) {
      if (!available(t, kind)) continue;
      for (const size of [1, 3, 5]) {
        let min = Infinity, max = -Infinity, wet = 0, adjacent = false, valid = true;
        for (let j = 0; j < size && valid; j++) for (let i = 0; i < size; i++) {
          const p = grid.get(x+i, y+j);
          if (!p || !available(p, kind)) { valid = false; break; }
          min = Math.min(min, p.surfaceZ);
          max = Math.max(max, p.surfaceZ);
          if (p.waterHeight) wet++;
          if (!adjacent) adjacent = DIR_DELTAS.some(({ dx, dy }) => {
            const n = grid.get(p.x + dx, p.y + dy);
            return n?.owned || n?.hasRights;
          });
        }
        if (!valid || !adjacent) {
          if (valid && kind === "land") remoteLand = true;
          continue;
        }
        const mid = (size-1)/2;
        const path = distances[(y+mid)*grid.width+x+mid]!;
        const score = path + distance + (max-min)/8 + (kind === "land" ? wet * 2 : 0);
        const key = kind + size;
        if ((best.get(key)?.score ?? Infinity) <= score) continue;
        best.set(key, { kind, size, x, y, water: wet, relief: max-min, distance: path, score,
          price: size*size*(kind === "land" ? rules.landPrice : rules.rightsPrice) });
      }
    }
  }
  const parcels = [...best.values()].sort((a, b) => b.size - a.size || a.score - b.score);
  const advice = [
    startAtGate &&
      "start with path_expansion from the park entrance",
    dry + " clear flat tiles near paths for compact builds",
    hills && hills + " sloping tiles (try prefer_tunnels)",
    water && water + " water tiles (bridge or tunnel under the bed)",
    rights && rights + " rights tiles (cross above or below ground)",
    remoteLand && !best.has("land1") && "land for sale beyond the boundary (extend rights first)",
    rules?.heightCap && "local height cap applies",
    rules?.landscapeLocked && "no grading",
  ].filter(Boolean).join(", ");
  return { parcels, advice };
}

/** Quotes belong to one director. No construction plan spends money on land implicitly. */
export class LandDesk {
  private next = 1;
  private quotes = new Map<number, Parcel>();

  async run(ctx: LiveContext, request: LandRequest): Promise<ActionExecutionFeedback> {
    if (request.action === "cancel") {
      this.quotes.clear();
      return { ok: true, message: "Land quotes cancelled." };
    }
    if (request.action === "survey") {
      const { parcels, advice } = surveyLand(await ctx.world.getGrid(), request.near);
      this.quotes.clear();
      const rows = parcels.map(p => {
        const id = this.next++;
        this.quotes.set(id, p);
        return "#" + id + " " + p.kind + " " + p.size + "×" + p.size + " at (" + p.x + "," + p.y + ") " +
          formatDollars(p.price) + ", " + p.distance + " tiles from path, " + p.water + " wet, relief " + p.relief/8;
      });
      return { ok: true, message: [advice, ...rows, rows.length ?
        "manage_land buy with quote and max_cost_dollars, or cancel. Rights exclude ground-level building." :
        "No adjoining parcel for sale."].join("\n") };
    }
    const p = request.quote === undefined ? undefined : this.quotes.get(request.quote);
    const fail = (message: string) => ({ ok: false, message });
    if (!p || request.cap === undefined || !Number.isFinite(request.cap) || request.cap < p.price)
      return fail("Missing, expired or over-budget land quote. Survey again or check the cap.");
    this.quotes.clear();
    const area = { x0: p.x, y0: p.y, width: p.size, height: p.size };
    const tiles = decodeMapTiles(await ctx.client.getMapTiles(area));
    if (tiles.length !== p.size*p.size || !tiles.every(t => available(t, p.kind)))
      return fail("Parcel changed. Survey again.");
    const centre = tiles[Math.floor(tiles.length/2)]!;
    const call = { action: "landbuyrights", landZ: Math.max(centre.surfaceZ, centre.waterHeight), args: {
      x1: tileToWorld(p.x), y1: tileToWorld(p.y), x2: tileToWorld(p.x + p.size - 1), y2: tileToWorld(p.y + p.size - 1), setting: p.kind === "land" ? 0 : 1,
    }};
    const [query, snapshot] = await Promise.all([ctx.client.queryBatch([call]), ctx.client.getSnapshot()]);
    const check = query.results[0];
    if (!check?.ok || check.cost !== p.price || (!snapshot.attendance?.noMoney && snapshot.cash < p.price))
      return fail("Price, funds or permission changed. Survey again.");
    const result = await ctx.scenes.act([call]);
    ctx.world.markDirty({ full: false, rects: [{ x0:p.x, y0:p.y, x1:p.x+p.size-1, y1:p.y+p.size-1 }] });
    const grid = await ctx.world.getGrid();
    if (!tiles.every(t => {
      const n = grid.get(t.x,t.y);
      return p.kind === "land" ? n?.owned : n?.hasRights;
    })) return fail("Could not verify the entire purchase. Check ownership before buying again.");
    return { ok: true, message: "Acquired " + tiles.length + " " + p.kind + " tiles for " +
      formatDollars(result.results[0]?.cost ?? p.price) + ". Start a fresh build search." };
  }
}
