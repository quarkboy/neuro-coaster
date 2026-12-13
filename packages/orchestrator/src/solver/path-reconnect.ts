import { DIR_DELTAS, type RideSummary, type TileSummary, type WallSummary } from "@neuro-coaster/protocol";
import { rideAccess } from "./ride-operations.ts";
import type { TileGrid } from "../world/tile-grid.ts";

export type Reconnection = (
  | {
      other: TileSummary;
      direction: number;
      from: number;
      to: number;
    }
  | { ride: number; station: number }
) & {
  id: string;
  target: TileSummary;
  fence: WallSummary & { x: number; y: number };
};

/** Only open a single low mesh fence separating a disconnected station
 * approach from a working midway. Never cut around a one-way restriction. */
export function reconnections(
  grid: TileGrid,
  rides: RideSummary[],
  mesh: number,
  repairs: string[] = [],
): Reconnection[] {
  const result: Reconnection[] = [];
  const access = rideAccess(grid);
  const reachable = new Set(grid.getReachablePathTiles().map((p) => p.x + "," + p.y));
  const physical = new Set(grid.getReachablePathTiles(true).map((p) => p.x + "," + p.y));
  const flat = (p?: TileSummary) =>
    p?.owned &&
    p.hasPath &&
    !p.upperPaths?.length &&
    !p.pathIsQueue &&
    p.pathSlopeDir === null &&
    !p.features?.length &&
    !p.hasEntrance &&
    !p.isParkEntrance;
  for (const ride of rides)
    for (const st of ride.stations) {
      if (ride.classification !== "ride") continue;
      const before = access(ride.id, st);
      if (before.entranceOK && before.exitOK) continue;
      const station = st.stationIndex ?? 0;
      const previous = result.length;
      for (const end of [before.approach, before.exit]) {
        if (!end || physical.has(end.x + "," + end.y)) continue;
        const t = grid.get(end.x, end.y);
        if (!t || !flat(t) || t.hasTrack || t.pathHasAddition) continue;
        for (const { dx, dy, dir } of DIR_DELTAS) {
          const n = grid.get(t.x + dx, t.y + dy);
          if (
            !n ||
            !flat(n) ||
            t.pathZ !== n.pathZ ||
            !reachable.has(n.x + "," + n.y) ||
            t.pathEdges & (1 << dir) ||
            n.pathEdges & (1 << (dir ^ 2))
          )
            continue;
          const walls = [t, n].flatMap((p, i) =>
            (p.walls ?? [])
              .filter((w) => w.direction === (dir ^ (2 * i)) && w.z === t.pathZ)
              .map((w) => ({ ...w, x: p.x, y: p.y })),
          );
          const fence = walls[0];
          if (walls.length !== 1 || fence.object !== mesh) continue;
          // Relaying this tile must not create another connection on a different side.
          if (
            DIR_DELTAS.some(
              (d) =>
                d.dir !== dir &&
                !(t.pathEdges & (1 << d.dir)) &&
                !grid.hasWallBetween(t.x, t.y, d.dir, t.pathZ) &&
                grid.get(t.x + d.dx, t.y + d.dy)?.hasPath,
            )
          )
            continue;
          const trial = grid.withSimulatedPaths([]);
          trial.get(t.x, t.y)!.pathEdges |= 1 << dir;
          trial.get(n.x, n.y)!.pathEdges |= 1 << (dir ^ 2);
          const after = rideAccess(trial)(ride.id, st);
          if ((st.entrance && !after.entranceOK) || (st.exit && !after.exitOK)) continue;
          if (before.entranceOK === after.entranceOK && before.exitOK === after.exitOK) continue;
          const id = "F" + [ride.id, station, t.x, t.y, dir, t.pathZ, mesh].map((v) => v.toString(36)).join("-");
          if (!result.some((c) => c.id === id)) result.push({ id, ride: ride.id, station, target: t, fence });
        }
      }
      if (result.length !== previous) continue;
      // Route an actual gap through the existing quoted station repair planner.
      // An existing physical route blocked by signs needs review, not a bypass.
      for (const side of ["exit", "entrance"] as const) {
        if (!st[side] || (side === "exit" ? before.exitOK : before.entranceOK)) continue;
        const end = side === "exit" ? before.exit : before.approach;
        const blocked = end && physical.has(end.x + "," + end.y);
        repairs.push(
          `#${ride.id} station ${station} missing ${side} access. ` +
            (blocked
              ? "Review one-way signs before building."
              : `Omit max_cost_dollars for a service_ride repair_${side} quote. Recheck shared access after repairs.`),
        );
        break;
      }
    }
  return result;
}

/** Join two facing dead ends only when doing so saves at least 24 steps
 * towards the gate. No junction, new tile or queue contact is allowed. */
export function exitLinks(grid: TileGrid, steps: Map<string, number>, mesh: number): Reconnection[] {
  const result: Reconnection[] = [];
  const bare = (t: TileSummary) =>
    t.hasPath &&
    t.owned &&
    !t.pathIsQueue &&
    !t.upperPaths?.length &&
    t.pathSlopeDir === null &&
    !t.hasEntrance &&
    !t.isParkEntrance &&
    !t.hasTrack &&
    !t.features?.length &&
    !t.pathHasAddition &&
    [1, 2, 4, 8].includes(t.pathEdges);
  for (const t of grid.getPathTiles()) {
    if (!bare(t)) continue;
    for (const wall of t.walls ?? []) {
      if (wall.object !== mesh || wall.z !== t.pathZ) continue;
      const direction = wall.direction;
      const delta = DIR_DELTAS.find((d) => d.dir === direction)!;
      const other = grid.get(t.x + delta.dx, t.y + delta.dy);
      if (
        !other ||
        !bare(other) ||
        other.pathZ !== t.pathZ ||
        t.pathEdges & (1 << direction) ||
        other.pathEdges & (1 << (direction ^ 2)) ||
        other.walls?.some((w) => w.direction === (direction ^ 2))
      )
        continue;
      const a = steps.get(t.x + "," + t.y),
        b = steps.get(other.x + "," + other.y);
      if (a === undefined || b === undefined || Math.abs(a - b) < 25) continue;
      if (
        DIR_DELTAS.some((d) => {
          if (d.dir === direction || grid.hasWallBetween(t.x, t.y, d.dir, t.pathZ)) return false;
          const side = grid.get(t.x + d.dx, t.y + d.dy);
          return side?.hasEntrance || (side?.hasPath && (!(t.pathEdges & (1 << d.dir)) || side.pathIsQueue));
        })
      )
        continue;
      const id = "E" + [t.x, t.y, direction, t.pathZ, mesh].join("-");
      result.push({
        id,
        target: t,
        other,
        direction,
        from: Math.max(a, b),
        to: Math.min(a, b) + 1,
        fence: { ...wall, x: t.x, y: t.y },
      });
    }
  }
  return result.sort((a, b) => ("from" in b ? b.from - b.to : 0) - ("from" in a ? a.from - a.to : 0));
}
