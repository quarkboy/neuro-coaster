import {
  DIR_DELTAS, HEAT_CELL_TILES, LAND_STEP_Z, worldToTile, type RideSummary, type SceneryFeature, type TileSummary, type TileXY,
} from "@neuro-coaster/protocol";
import { cleaningGraph, key } from "./handyman.ts";
import { guestEdgeOpen, pathEdgesMeet, type TileGrid } from "./tile-grid.ts";

export type Gate = TileXY & { z: number; direction: number };
export type Detour = {
  id: string; count: number; gates: Gate[];
  cells: string[];
  tiles: Array<TileXY & { z: number }>;
  junctions: number; deadEnds: number; kind: "branch" | "loop" | "district";
};
interface Node {
  path: TileSummary;
  adjacent: Node[];
  outgoing: Set<Node>;
}
const direction = (a: Node, b: Node) => DIR_DELTAS.find(d =>
  a.path.x+d.dx === b.path.x && a.path.y+d.dy === b.path.y)!.dir;

function flood(seeds: Node[], allow: (from: Node, to: Node) => boolean) {
  const order = [...seeds];
  const parent = new Map<Node, Node | undefined>(seeds.map(p => [p, undefined]));
  for (const p of order) for (const n of p.adjacent) {
    if (parent.has(n) || !allow(p,n)) continue;
    parent.set(n,p);
    order.push(n);
  }
  return parent;
}

export function pathAccess(grid: TileGrid, rides: RideSummary[], pending: SceneryFeature[] = []) {
  const active = cleaningGraph(grid, rides).size;
  const banners = grid.getPathTiles().flatMap(t => t.features?.filter(f => f.type === "banner" && f.noEntry) ?? []);
  const physical = banners.length ? cleaningGraph(grid, rides, undefined, true).size : active;
  const signed = banners.filter((f): f is SceneryFeature & {bannerId: number} => !!f.owned && f.bannerId !== undefined);
  const detours: Detour[] = [];
  const exitSteps = new Map<string, number>();
  const result = { exitSteps, active, physical, signed, detours, junctions: 0, deadEnds: 0, core: 0 };

  // Staff patrols merge stacked decks. Guests cannot switch levels at a crossing
  // or walk through a queue. Include paths behind old signs for the escape check.
  const levels = new Map<string, Node[]>();
  const paths: Node[] = [];
  for (const path of grid.getReachablePathTiles(true)) {
    const p: Node = { path, adjacent: [], outgoing: new Set() };
    paths.push(p);
    const k = key(path);
    levels.set(k, [...levels.get(k) ?? [], p]);
  }
  const roots: Node[] = [];
  const destinations = new Set<Node>();
  // Stalls lack entrance huts. For rides, use each actual hut rather than a
  // radius around the station centre, which can be on another level.
  const accessPoints = new Set<string>();
  for (const ride of rides) for (const s of ride.stations) {
    const huts = [s.entrance, s.exit];
    for (const point of huts.some(Boolean) ? huts : [s]) {
      if (point) accessPoints.add(key({ x: worldToTile(point.x), y: worldToTile(point.y) }));
    }
  }
  for (const p of paths) {
    const t = p.path;
    const tile = grid.get(t.x,t.y)!;
    if (t.isParkEntrance) roots.push(p);
    if (!t.owned || t.hasEntrance || accessPoints.has(key(t)) || t.upperPaths?.length) destinations.add(p);
    for (const {dx,dy,dir} of DIR_DELTAS) {
      const n = grid.get(t.x+dx,t.y+dy);
      if (!n) continue;
      if (n.isParkEntrance && !grid.hasWallBetween(t.x,t.y,dir) &&
          (!t.pathEdges || t.pathEdges & (1 << dir)) &&
          t.pathZ + (t.pathSlopeDir === dir ? LAND_STEP_Z : 0) ===
          (n.hasPath ? n.pathZ : n.spans?.find(s=>s.kind==="entrance")?.baseZ ?? n.surfaceZ)) roots.push(p);
      if (n.hasEntrance || accessPoints.has(key(n)) || (n.hasPath && [n,...n.upperPaths ?? []].some(l =>
          l.pathIsQueue && pathEdgesMeet(t,l,dir)))) destinations.add(p);
      for (const other of levels.get(key(n)) ?? []) {
        if (!pathEdgesMeet(t,other.path,dir)) continue;
        p.adjacent.push(other);
        if (guestEdgeOpen(tile,t,dir)) p.outgoing.add(other);
      }
    }
  }
  if (!roots.length) return result;
  const open = (a: Node,b: Node) => a.outgoing.has(b);
  const forward = flood(roots, open);
  const back = flood(roots, (a,b) => open(b,a));
  // Breadth-first parents precede their children. Keep the return distance
  // for guest-accessible, single-level paths only. A one-way sign must not
  // itself create the apparent need for a new connection.
  const unrestricted = banners.length ? flood(roots, () => true) : back;
  const physicalSteps = new Map<Node,number>();
  for (const [p,parent] of unrestricted) physicalSteps.set(p,parent ? physicalSteps.get(parent)!+1 : 0);
  const steps = new Map<Node,number>();
  for (const [p,parent] of back) {
    const distance = parent ? steps.get(parent)!+1 : 0;
    steps.set(p,distance);
    if (forward.has(p) && !p.path.upperPaths?.length && distance === physicalSteps.get(p))
      exitSteps.set(key(p.path),distance);
  }
  const core = new Set(roots);
  for (const p of forward.keys()) {
    if (p.outgoing.size >= 3) result.junctions++;
    if (p.outgoing.size <= 1) result.deadEnds++;
    if (!destinations.has(p) && back.has(p)) continue;
    for (const tree of [forward, back]) {
      for (let q: Node | undefined = p; q; q = tree.get(q)) core.add(q);
    }
  }
  // Move a boundary inward if it would need two signs on the same tile.
  const frontier = [...core];
  for (const p of frontier) {
    const t = p.path;
    const outgoing = [...p.outgoing].filter(n => !core.has(n));
    if (outgoing.length === 1 && t.owned && !t.hasEntrance && !t.isParkEntrance &&
        !t.upperPaths?.length && t.pathSlopeDir === null && !t.features?.some(f => f.type === "banner" &&
          !pending.some(s => s.bannerId === f.bannerId && f.owned && !f.noEntry))) continue;
    for (const n of outgoing) { core.add(n); frontier.push(n); }
  }
  result.core = core.size;
  const seen = new Set(core);
  for (const p of forward.keys()) {
    if (seen.has(p)) continue;
    const branch = flood([p], (_,n) => forward.has(n) && !core.has(n));
    const gates: Gate[] = [];
    let junctions = 0, deadEnds = 0;
    for (const n of branch.keys()) {
      seen.add(n);
      if (n.outgoing.size >= 3) junctions++;
      if (n.outgoing.size <= 1) deadEnds++;
      for (const a of n.adjacent) if (core.has(a) && open(a,n)) {
        if (a.outgoing.size === 3) junctions++;
        gates.push({ x: a.path.x, y: a.path.y, z: a.path.pathZ, direction: direction(a,n) });
      }
    }
    if (!gates.length || gates.length > 12 || branch.size < 3) continue;
    const cut = (a: Node,b: Node) => core.has(a) && branch.has(b);
    const remaining = flood(roots, (a,b) => !cut(a,b) && open(a,b));
    const escape = flood(roots, (a,b) => !cut(b,a) && open(b,a));
    // Exactly the predicted tiles must disappear. Even guests already behind
    // a different sign must retain any existing escape route.
    if (paths.some(q => remaining.has(q) !== (forward.has(q) && !branch.has(q)) ||
        (back.has(q) && !escape.has(q)))) continue;
    const cells = [...new Set([...branch.keys()].map(({path}) =>
      Math.floor(path.x / HEAT_CELL_TILES) + "," + Math.floor(path.y / HEAT_CELL_TILES)))];
    const signature = gates.map(g => [g.x,g.y,g.z,g.direction].join("-")).sort().join("_") + ":" +
      [...branch.keys()].map(n=>key(n.path)+","+n.path.pathZ).sort().join("_");
    let hash = 2166136261;
    for (const c of signature) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    const id = "D" + (hash >>> 0).toString(36);
    const kind = gates.length === 1 ? "branch" : gates.length === 2 && !deadEnds ? "loop" : "district";
    const tiles = [...branch.keys()].map(({path}) => ({ x: path.x, y: path.y, z: path.pathZ }));
    detours.push({ id, count: branch.size, gates, cells, kind, junctions, deadEnds, tiles });
  }
  detours.sort((a,b) => b.count-a.count);
  return result;
}
