import { DIR_DELTAS, worldToTile, type RideSummary, type SceneryFeature, type TileXY } from "@neuro-coaster/protocol";
import { cleaningGraph, type PathPoint } from "./handyman.ts";
import { guestEdgeOpen, type TileGrid } from "./tile-grid.ts";

export type Gate = TileXY & { z: number; direction: number };
export type Detour = { id: string; count: number; gates: Gate[] };
const direction = (a: TileXY, b: TileXY) => DIR_DELTAS.find(d => a.x+d.dx === b.x && a.y+d.dy === b.y)!.dir;

function flood(seeds: PathPoint[], allow: (from: PathPoint, to: PathPoint) => boolean) {
  const order = [...seeds];
  const parent = new Map<PathPoint, PathPoint | undefined>(seeds.map(p => [p, undefined]));
  for (const p of order) for (const n of p.adjacent) {
    if (parent.has(n) || !allow(p,n)) continue;
    parent.set(n,p);
    order.push(n);
  }
  return parent;
}

// Keep the entrance avenue and a walking route both to and from each
// destination. Offer the remaining long branches and loops as explicit choices.
export function pathAccess(grid: TileGrid, rides: RideSummary[], pending: SceneryFeature[] = []) {
  const graph = cleaningGraph(grid, rides);
  const paths = [...graph.values()];
  const tile = (p: TileXY) => grid.get(p.x,p.y)!;
  const banners = grid.getPathTiles().flatMap(t => t.features?.filter(f => f.type === "banner" && f.noEntry) ?? []);
  const physical = banners.length ? cleaningGraph(grid, rides, undefined, true).size : graph.size;
  const signed = banners.filter((f): f is SceneryFeature & {bannerId: number} => !!f.owned && f.bannerId !== undefined);
  const detours: Detour[] = [];
  const result = { active: graph.size, physical, signed, detours };
  const near = (p: TileXY) => [tile(p), ...DIR_DELTAS.map(d => grid.get(p.x+d.dx,p.y+d.dy))];
  const roots = paths.filter(p => near(p).some(t => t?.isParkEntrance));
  if (!roots.length) return result;
  const open = (a: PathPoint,b: PathPoint) => guestEdgeOpen(tile(a),tile(a),direction(a,b));
  const forward = flood(roots, open);
  const back = flood(roots, (a,b) => open(b,a));
  const core = new Set(roots);
  function protect(p: PathPoint) {
    for (const tree of [forward, back]) {
      for (let q: PathPoint | undefined = p; q; q = tree.get(q)) core.add(q);
    }
  }
  // Double-width avenues and plazas have squares of four connected paths.
  const wide = (p: PathPoint) => p.adjacent.some(a => a.adjacent.some(b =>
    Math.abs(p.x-b.x) === 1 && Math.abs(p.y-b.y) === 1 &&
    p.adjacent.some(c => c !== a && c.adjacent.includes(b))));
  const stations = rides.flatMap(r => r.stations.flatMap(s => [s, ...(s.exit ? [s.exit] : [])]))
    .map(s => ({ x: worldToTile(s.x), y: worldToTile(s.y) }));
  for (const p of paths) {
    if (p.queue || !forward.has(p) || !back.has(p) || tile(p).upperPaths?.length || wide(p) ||
        near(p).some(t => t?.hasEntrance) ||
        stations.some(s => Math.abs(p.x-s.x)+Math.abs(p.y-s.y) <= 2)) protect(p);
  }
  // Move each gate inwards until it has its own flat, unoccupied tile.
  // Never close a return edge or assume a single sign cuts a loop.
  const frontier = [...core];
  for (const p of frontier) {
    const t = tile(p);
    const outgoing = p.adjacent.filter(n => !core.has(n) && open(p,n));
    if (outgoing.length === 1 && t.owned && !p.queue && !t.hasEntrance && !t.isParkEntrance &&
        !t.upperPaths?.length && t.pathSlopeDir === null && !t.features?.some(f => f.type === "banner" && !pending.some(s => s.bannerId === f.bannerId && f.owned && !f.noEntry))) continue;
    for (const n of outgoing) { core.add(n); frontier.push(n); }
  }
  const seen = new Set(core);
  for (const p of paths) {
    if (seen.has(p)) continue;
    const branch = flood([p], (_,n) => !core.has(n));
    const gates: Gate[] = [];
    for (const n of branch.keys()) {
      seen.add(n);
      for (const a of n.adjacent) if (core.has(a) && open(a,n))
        gates.push({ x: a.x, y: a.y, z: a.z, direction: direction(a,n) });
    }
    if (branch.size < 8 || !gates.length || gates.length > 6) continue;
    const cut = (a: PathPoint,b: PathPoint) => core.has(a) && branch.has(b);
    const remaining = flood(roots, (a,b) => !cut(a,b) && open(a,b));
    const escape = flood(roots, (a,b) => !cut(b,a) && open(b,a));
    if (paths.some(q => (!branch.has(q) && forward.has(q) && !remaining.has(q)) || (back.has(q) && !escape.has(q)))) continue;
    const signature = gates.map(g => [g.x,g.y,g.z,g.direction].join("-")).sort().join("_") + "-" + branch.size;
    let hash = 2166136261;
    for (const c of signature) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    const id = "D" + (hash >>> 0).toString(36);
    detours.push({ id, count: branch.size, gates });
  }
  detours.sort((a,b) => b.count-a.count);
  return result;
}
