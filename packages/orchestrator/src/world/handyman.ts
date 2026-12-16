import {
  DIR_DELTAS, PERSISTENT_LITTER_TICKS,
  HEAT_CELL_TILES,
  RideType,
  TILE_SIZE,
  tileToWorld,
  worldToTile,
  type GuestsSummary,
  type LitterSummary,
  type PathLayer,
  type RideSummary,
  type StaffSummary,
  type TileXY,
  type ZoneSummary,
} from "@neuro-coaster/protocol";
import { guestEdgeOpen, pathEdgesMeet, type TileGrid } from "./tile-grid.ts";
import type { StaffPatrolBox } from "./zones.ts";

export const key = (p: TileXY) => p.x + "," + p.y;
export const sameSector = (p: TileXY, z: ZoneSummary) => Math.floor(p.x / 16) === Math.floor(z.centerX / 16) && Math.floor(p.y / 16) === Math.floor(z.centerY / 16);
export interface PathPoint extends TileXY {
  z: number;
  weight: number;
  adjacent: PathPoint[];
  queue: boolean;
  easyDrop: boolean;
  layers?: Set<PathLayer>;
}
type Graph = Map<string, PathPoint>;
const load = (group: PathPoint[]) => group.reduce((sum, p) => sum + p.weight, 0);

// Traverse individual path layers before projecting to OpenRCT2's two-dimensional patrol mask.
export function cleaningGraph(grid: TileGrid, rides: RideSummary[], guests?: GuestsSummary, ignoreBanners = false): Graph {
  const graph: Graph = new Map();
  const queue: Array<{ p: PathPoint; layer: PathLayer }> = [];
  const seen = new Set<PathLayer>();
  function visit(x: number, y: number, layer: PathLayer) {
    const id = key({ x, y });
    let p = graph.get(id);
    if (!p) {
      const tile = grid.get(x, y)!;
      p = {
        x,
        y,
        z: layer.pathZ,
        queue: layer.pathIsQueue,
        easyDrop: tile.owned && !tile.hasScenery && !tile.hasTrack && layer.pathSlopeDir === null,
        weight: 1,
        adjacent: [],
      };
      graph.set(id, p);
    }
    (p.layers ??= new Set()).add(layer);
    if (!seen.has(layer)) {
      seen.add(layer);
      if (layer.pathHasBin) p.weight += 2;
      queue.push({ p, layer });
    }
    return p;
  }
  for (const t of grid.getReachablePathTiles(ignoreBanners)) {
    if (!t.owned && !t.hasRights) continue;
    // Reachability exposes upper decks as tile views. Use the original
    // layer identity so traversing back to it cannot count a bin twice.
    const tile = grid.get(t.x, t.y)!;
    visit(t.x, t.y, tile.upperPaths?.find(p => p.pathZ === t.pathZ) ?? tile);
  }
  for (let i = 0; i < queue.length; i++) {
    const { p, layer } = queue[i];
    for (const { dx, dy, dir } of DIR_DELTAS) {
      if (!(layer.pathEdges & (1 << dir))) continue;
      if (!ignoreBanners && !guestEdgeOpen(grid.get(p.x,p.y)!, layer, dir)) continue;
      const t = grid.get(p.x + dx, p.y + dy);
      if (!t?.hasPath || !(t.owned || t.hasRights)) continue;
      for (const other of [t, ...(t.upperPaths ?? [])]) {
        if (!pathEdgesMeet(layer, other, dir)) continue;
        const next = visit(t.x, t.y, other);
        // Staff ignore signs, but only serve tiles guests can reach.
        if (!p.adjacent.includes(next)) p.adjacent.push(next);
        if (!next.adjacent.includes(p)) next.adjacent.push(p);
      }
    }
  }
  const heat = new Map(guests?.heatCells.map((c) => [key({ x: c.cellX, y: c.cellY }), c.count]));
  for (const p of graph.values()) {
    const cell = key({ x: Math.floor(p.x / HEAT_CELL_TILES), y: Math.floor(p.y / HEAT_CELL_TILES) });
    p.weight += Math.min(4, (heat.get(cell) ?? 0) / 8);
  }
  for (const t of guests?.litter ?? []) {
    const p = graph.get(key(t));
    if (p) p.weight += (t.observedTicks ?? 0) >= PERSISTENT_LITTER_TICKS ? 12 : 6;
  }
  for (const ride of rides) {
    const food = ride.type === RideType.FOOD_STALL || ride.type === RideType.DRINK_STALL;
    if (!food && !(ride.nausea >= 400)) continue;
    for (const st of ride.stations) {
      const source = food ? st : (st.exit ?? st);
      for (let dx = -3; dx <= 3; dx++)
        for (let dy = -3; dy <= 3; dy++) {
          const p = graph.get(key({ x: worldToTile(source.x) + dx, y: worldToTile(source.y) + dy }));
          if (p) p.weight += Math.max(0, 4 - Math.abs(dx) - Math.abs(dy));
        }
    }
  }
  return graph;
}

function walk(start: PathPoint, available: Set<PathPoint>) {
  const parent = new Map<PathPoint, PathPoint>();
  const order = [start];
  available.delete(start);
  for (let i = 0; i < order.length; i++) {
    for (const next of order[i].adjacent) {
      if (!available.delete(next)) continue;
      parent.set(next, order[i]);
      order.push(next);
    }
  }
  return { order, parent };
}

function components(points: PathPoint[]) {
  const remaining = new Set(points);
  return points.flatMap((p) => (remaining.has(p) ? [walk(p, remaining).order] : [])).sort((a, b) => load(b) - load(a));
}

// Cutting one spanning-tree edge guarantees both halves can still be walked.
function split(group: PathPoint[], count: number): PathPoint[][] {
  if (count <= 1 || group.length < 4) return [group];
  const end = walk(group[0], new Set(group)).order.at(-1)!;
  const { order, parent } = walk(end, new Set(group));
  const weights = new Map(group.map((p) => [p, p.weight]));
  const sizes = new Map(group.map((p) => [p, 1]));
  const share = Math.floor(count / 2);
  const target = (load(group) * share) / count;
  let cut = order[1];
  let best = Infinity;
  for (let i = order.length - 1; i > 0; i--) {
    const p = order[i],
      up = parent.get(p)!;
    const weight = weights.get(p)!;
    weights.set(up, weights.get(up)! + weight);
    const size = sizes.get(p)!;
    sizes.set(up, sizes.get(up)! + size);
    // With no neighbouring patrol tile Staff::getValidPatrolDirections
    // allows all four directions, so a singleton cannot contain a worker.
    if (size < 2 || group.length - size < 2) continue;
    if (Math.abs(target - weight) < best) {
      cut = p;
      best = Math.abs(target - weight);
    }
  }
  if (!Number.isFinite(best)) return [group];
  const branch = new Set([cut]);
  for (const p of order) if (branch.has(parent.get(p)!)) branch.add(p);
  const k = Math.min(
    Math.floor(branch.size / 2),
    Math.max(share, count - Math.floor((group.length - branch.size) / 2)),
  );
  return [
    ...split(
      order.filter((p) => !branch.has(p)),
      count - k,
    ),
    ...split([...branch], k),
  ];
}

export function zonePaths(graph: Graph, zone: ZoneSummary) {
  const groups = components(
    [...graph.values()].filter(
      (p) =>
        Math.floor(p.x / 16) === Math.floor(zone.centerX / 16) &&
        Math.floor(p.y / 16) === Math.floor(zone.centerY / 16),
    ),
  );
  const area = groups.find((g) => g.length >= 2);
  if (area) return area;
  const edge = groups.find((g) => g[0].adjacent.length)?.[0];
  return edge ? [edge, edge.adjacent[0]] : [];
}

// Expand along a shortest walking route, even when the two sectors don't touch.
export function connect(graph: Graph, from: PathPoint[], to: PathPoint[]): PathPoint[] | undefined {
  const targets = new Set(to);
  const queue = [...from];
  const visited = new Set(queue);
  const parent = new Map<PathPoint, PathPoint>();
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    if (targets.has(p)) {
      const result = new Set([...from, ...to]);
      for (let q: PathPoint | undefined = p; q; q = parent.get(q)) result.add(q);
      return [...result];
    }
    for (const n of p.adjacent)
      if (!visited.has(n) && graph.has(key(n))) {
        visited.add(n);
        queue.push(n);
        parent.set(n, p);
      }
  }
}

function partition(groups: PathPoint[][], workers: number) {
  const counts = groups.map(() => 1);
  for (let i = groups.length; i < workers; i++) {
    let next = -1;
    for (const [index, g] of groups.entries()) {
      if (
        counts[index] < Math.floor(g.length / 2) &&
        (next < 0 || load(g) / counts[index] > load(groups[next]) / counts[next])
      )
        next = index;
    }
    if (next < 0) break;
    counts[next]++;
  }
  return groups.flatMap((g, i) => split(g, counts[i]));
}

/** Grow existing connected masks outwards after a construction edit.
 * A roster change or a severed territory needs the full partitioner. */
export function extendPatrols(graph: Graph, staff: StaffSummary[]) {
  const cleaners = staff.filter(s => s.staffType === "handyman");
  const remaining = new Set(graph.values());
  for (const s of cleaners) {
    if (s.patrolMode !== "manual") continue;
    for (const t of s.patrol ?? []) remaining.delete(graph.get(key(t))!);
  }
  const plans = new Map<number, PathPoint[]>();
  const frontier: Array<[PathPoint, PathPoint[]]> = [];
  for (const s of cleaners) {
    if (s.patrolMode && s.patrolMode !== "auto") continue;
    const area = (s.patrol ?? []).flatMap(t => graph.get(key(t)) ?? []);
    if (area.length < 2 || components(area).length !== 1) return;
    for (const p of area) {
      if (!remaining.delete(p)) return;
      frontier.push([p, area]);
    }
    plans.set(s.id, area);
  }
  for (const [p, area] of frontier) {
    if (!remaining.size) break;
    for (const next of p.adjacent) {
      if (!remaining.delete(next)) continue;
      area.push(next);
      frontier.push([next, area]);
    }
  }
  return remaining.size ? undefined : plans;
}

/** Preserve connected masks across small edits. A new hire can often take
 * half a busy route without forcing every other worker to repaint. */
function localPatrols(graph: Graph, cleaners: StaffSummary[], workers: StaffSummary[]) {
  const hires = workers.filter(s => !s.patrol?.length);
  if (hires.length === workers.length) return;
  const plans = extendPatrols(graph, cleaners.filter(s => !hires.includes(s)));
  if (!plans?.size) return;
  for (const hire of hires) {
    const [id, route] = [...plans].sort((a, b) => load(b[1]) - load(a[1]))[0];
    const [first, second] = split(route, 2);
    if (!second) return;
    const worker = workers.find(s => s.id === id)!;
    const here = key({ x: worldToTile(worker.x), y: worldToTile(worker.y) });
    const keepSecond = second.some(p => key(p) === here);
    plans.set(id, keepSecond ? second : first);
    plans.set(hire.id, keepSecond ? first : second);
  }
  // Same workload tolerance as the full planner. Retain its fallback for
  // bottlenecks, shared connectors, disconnected paths and large imbalances.
  const weights = [...plans.values()].map(load);
  const average = weights.reduce((a, b) => a + b, 0) / weights.length;
  return weights.every(w => w <= 1.3 * average) ? plans : undefined;
}

export function planHandymen(graph: Graph, staff: StaffSummary[]) {
  const cleaners = staff.filter((s) => s.staffType === "handyman");
  const workers = cleaners.filter((s) => !s.patrolMode || s.patrolMode === "auto").sort((a, b) => a.id - b.id);
  const plans = new Map<number, PathPoint[]>();
  if (!workers.length) return plans;
  const local = localPatrols(graph, cleaners, workers);
  if (local) return local;
  const reserved = new Set(cleaners.filter((s) => s.patrolMode === "manual").flatMap((s) => s.patrol?.map(key) ?? []));
  const groups = components([...graph.values()].filter((p) => !reserved.has(key(p))));
  // Keep only the connectors needed to traverse a pinned area. If isolated
  // islands outnumber workers, prioritize workload and report uncovered tiles.
  while (groups.length > workers.length) {
    const tail = groups.pop()!;
    const routes = groups
      .map((g, i) => ({ i, route: connect(graph, g, tail), size: g.length }))
      .filter((r) => r.route)
      .sort((a, b) => a.route!.length - a.size - (b.route!.length - b.size));
    if (routes.length) groups[routes[0].i] = routes[0].route!;
  }
  let territories = partition(groups, workers.length);
  // Several pinned crossings can strand *every* other worker on small
  // islands. Merge across the shortest pinned crossings in stages, then
  // redivide the connected network. Charge for all shared walking distance.
  const score = (areas: PathPoint[][]) => Math.max(0, ...areas.map(load)) + load(areas.flat());
  if (reserved.size && groups.length > 1 && Math.max(...territories.map(load)) >
      1.3 * load(territories.flat()) / workers.length) {
    const pool = [...groups];
    while (pool.length > 1) {
      const tail = pool.pop()!;
      const routes = pool.flatMap((g, i) => {
        const route = connect(graph, g, tail);
        if (!route) return [];
        const ends = new Set([...g, ...tail]);
        const bridge = route.filter(p => !ends.has(p));
        return bridge.every(p => reserved.has(key(p))) ? [{ i, route, cost: load(bridge) }] : [];
      }).sort((a,b) => a.cost - b.cost);
      if (!routes.length) break;
      pool[routes[0].i] = routes[0].route;
      const candidate = partition(pool, workers.length);
      if (candidate.length >= territories.length && score(candidate) < score(territories)) territories = candidate;
    }
  }
  // A pinned route may isolate a single remaining tile. Share just its
  // connecting edge. Truly isolated tiles stay visible as coverage gaps.
  for (const g of territories) {
    if (g.length === 1 && g[0].adjacent.length) g.push(g[0].adjacent[0]);
  }
  const previous = workers.map((s) => (s.patrol ?? []).flatMap((t) => graph.get(key(t)) ?? []));
  const total = territories.reduce((sum, g) => sum + load(g), 0);
  // Leave balanced, connected patrols alone as crowds move between heat cells.
  const oldTiles = new Set(previous.flat());
  if (
    previous.every((g) => g.length >= 2 && components(g).length === 1 && load(g) <= (1.3 * total) / workers.length) &&
    oldTiles.size === previous.flat().length &&
    oldTiles.size === territories.flat().length &&
    territories.every((g) => g.every((t) => oldTiles.has(t)))
  ) {
    return new Map(workers.map((s, i) => [s.id, previous[i]]));
  }
  const pairs = workers
    .flatMap((s) => {
      const prev = new Set(s.patrol?.map(key));
      return territories
        .filter((g) => g.length >= 2)
        .map((g) => ({
          s,
          g,
          overlap: g.filter((p) => prev.has(key(p))).length,
          distance: g.reduce(
            (d, p) => Math.min(d, Math.abs(p.x - worldToTile(s.x)) + Math.abs(p.y - worldToTile(s.y))),
            Infinity,
          ),
        }));
    })
    .sort((a, b) => b.overlap - a.overlap || a.s.id - b.s.id || a.distance - b.distance);
  const taken = new Set<PathPoint[]>();
  for (const { s, g } of pairs)
    if (!taken.has(g) && !plans.has(s.id)) {
      taken.add(g);
      plans.set(s.id, g);
    }
  for (const s of workers) if (!plans.has(s.id)) plans.set(s.id, []);
  return plans;
}

export function patrolBoxes(points: TileXY[]): StaffPatrolBox[] {
  const boxes: StaffPatrolBox[] = [];
  for (const p of [...points].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = boxes.at(-1);
    const x = tileToWorld(p.x),
      y = tileToWorld(p.y);
    if (last && last.y1 === y && last.x2 + TILE_SIZE === x) last.x2 = x;
    else boxes.push({ x1: x, x2: x, y1: y, y2: y });
  }
  // Merge equal row spans vertically, never filling holes or widening corners.
  const merged: StaffPatrolBox[] = [];
  const lastRow = new Map<string, StaffPatrolBox>();
  for (const box of boxes) {
    const span = box.x1 + "," + box.x2;
    const prev = lastRow.get(span);
    if (prev && prev.y2 + TILE_SIZE === box.y1) prev.y2 = box.y2;
    else {
      lastRow.set(span, box);
      merged.push(box);
    }
  }
  return merged;
}

export function cleaningCoverage(graph: Graph, staff: StaffSummary[], zones: ZoneSummary[]) {
  const assigned = new Map<string, number>();
  for (const s of staff) {
    if (s.staffType !== "handyman") continue;
    for (const p of s.patrol ?? []) assigned.set(key(p), (assigned.get(key(p)) ?? 0) + 1);
  }
  const sector = (x: number, y: number) => key({ x: Math.floor(x / 16), y: Math.floor(y / 16) });
  const byZone = new Map(zones.map((z) => [sector(z.centerX, z.centerY), { id: z.id, missing: 0, weight: 0 }]));
  let covered = 0,
    overlap = 0;
  for (const p of graph.values()) {
    const count = assigned.get(key(p)) ?? 0;
    if (count) covered++;
    if (count > 1) overlap++;
    const z = byZone.get(sector(p.x, p.y));
    if (!z) continue;
    if (!count) z.missing++;
    z.weight += p.weight / Math.max(1, count);
  }
  const pressure = [...byZone.values()]
    .filter((z) => z.weight > 0)
    .sort((a, b) => b.missing - a.missing || b.weight - a.weight)
    .slice(0, 3);
  return { covered, total: graph.size, overlap, pressure };
}

export function litterLayer(grid: TileGrid, p: LitterSummary) {
  const t = grid.get(p.x, p.y);
  const z = p.z;
  if (!t?.hasPath || z === undefined) return;
  return [t, ...(t.upperPaths ?? [])].find(l => z >= l.pathZ && z < l.pathZ + (l.pathSlopeDir === null ? 8 : 16));
}

/** Separate physical access from zone coverage. A sweeper can cross guest signs. */
export function litterAccess(grid: TileGrid, guests: GuestsSummary, zones: ZoneSummary[]) {
  if (!guests.litter?.length) return "";
  const graph = cleaningGraph(grid, [], undefined, true);
  let offPath = 0, isolated = 0;
  const areas = new Map<number, number>();
  for (const p of guests.litter) {
    const path = litterLayer(grid, p);
    if (!path) {
      offPath++;
      continue;
    }
    if (graph.get(key(p))?.layers?.has(path)) continue;
    isolated++;
    const zone = zones.find(a => sameSector(p, a));
    if (zone) areas.set(zone.id, (areas.get(zone.id) ?? 0) + 1);
  }
  const zonesByCount = [...areas].sort((a,b) => b[1] - a[1]).slice(0,4)
    .map(([id,n]) => `#${id} (${n})`).join(", ");
  return [
    isolated ? `${isolated} on isolated paths${zonesByCount ? " in " + zonesByCount : ""}.` : "",
    offPath ? `${offPath} without matching path height.` : "",
  ].filter(Boolean).join(" ");
}
