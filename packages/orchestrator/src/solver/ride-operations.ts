import {
  DIR_DELTAS,
  LAND_STEP_Z,
  worldToTile,
  type RideSummary,
  type PathLayer,
  type TileXY,
  type ParkSnapshot,
} from "@neuro-coaster/protocol";
import { guestEdgeOpen, pathEdgesMeet, type TileGrid } from "../world/tile-grid.ts";
import { queueTarget } from "./queue-length.ts";

type Deck = TileXY & PathLayer;
type Station = RideSummary["stations"][number];
const key = (p: Deck) => [p.x, p.y, p.pathZ].join(",");
const edge = (p: Deck, dir: number) => p.pathZ + (p.pathSlopeDir === dir ? LAND_STEP_Z : 0);
const decks = (grid: TileGrid, x: number, y: number): Deck[] => {
  const t = grid.get(x, y);
  return t?.hasPath ? [t, ...(t.upperPaths ?? []).map((l) => ({ ...l, x, y }))] : [];
};

export function doorstep(hut: Station["exit"]) {
  if (hut?.direction === undefined || hut.z === undefined) return;
  const fromDir = hut.direction ^ 2;
  const { dx, dy } = DIR_DELTAS.find((d) => d.dir === fromDir)!;
  return { x: worldToTile(hut.x) + dx, y: worldToTile(hut.y) + dy, z: hut.z, fromDir };
}

/** A sign can allow the trip out without allowing the trip back. Keep the two searches separate. */
export function rideAccess(grid: TileGrid) {
  const inbound = new Set(grid.getReachablePathTiles().map(key));
  const paths = grid.getReachablePathTiles(true);
  const returns = paths.filter(
    (p) =>
      p.isParkEntrance ||
      DIR_DELTAS.some(({ dx, dy, dir }) => {
        const gate = grid.get(p.x + dx, p.y + dy);
        return (
          gate?.isParkEntrance &&
          p.pathEdges & (1 << dir) &&
          guestEdgeOpen(p, p, dir) &&
          edge(p, dir) === (gate.spans?.find((s) => s.kind === "entrance")?.baseZ ?? gate.surfaceZ)
        );
      }),
  );
  const outbound = new Set((returns.length || grid.getParkEntranceTile() ? returns : paths).map(key));
  for (let i = 0; i < returns.length; i++) {
    const p = returns[i]!;
    for (const { dx, dy, dir } of DIR_DELTAS) {
      for (const n of decks(grid, p.x + dx, p.y + dy)) {
        if (
          n.pathIsQueue ||
          outbound.has(key(n)) ||
          !pathEdgesMeet(p, n, dir) ||
          !guestEdgeOpen(grid.get(n.x, n.y)!, n, dir ^ 2)
        )
          continue;
        outbound.add(key(n));
        returns.push({ ...grid.get(n.x, n.y)!, ...n });
      }
    }
  }

  return (rideId: number, st: Station) => {
    const at = (hut: Station["exit"]) => {
      const p = doorstep(hut);
      if (!p) return;
      const dir = p.fromDir ^ 2;
      return decks(grid, p.x, p.y).find((n) => n.pathEdges & (1 << dir) && edge(n, dir) === p.z);
    };
    const exit = at(st.exit);
    const exitOK = !!exit && !exit.pathIsQueue && outbound.has(key(exit));
    const queue: Deck[] = [];
    const seen = new Set<string>();
    let current = at(st.entrance);
    const door = doorstep(st.entrance);
    if (current && door && !guestEdgeOpen(grid.get(current.x, current.y)!, current, door.fromDir ^ 2))
      current = undefined;
    let entranceOK = false;
    while (current && !seen.has(key(current))) {
      if (!current.pathIsQueue) {
        entranceOK = inbound.has(key(current));
        break;
      }
      if (current.queueRideId !== rideId || current.queueStation !== (st.stationIndex ?? 0)) break;
      queue.push(current);
      seen.add(key(current));
      const here: Deck = current;
      current = undefined;
      for (const { dx, dy, dir } of DIR_DELTAS) {
        const next = decks(grid, here.x + dx, here.y + dy).find(
          (n) => !seen.has(key(n)) && pathEdgesMeet(here, n, dir) && guestEdgeOpen(grid.get(n.x, n.y)!, n, dir ^ 2),
        );
        if (next) {
          current = next;
          break;
        }
      }
    }
    return { entranceOK, exitOK, queue, approach: current, exit };
  };
}

interface Sample {
  tick: number;
  customers: number;
}
interface RecordEntry {
  type: number;
  broken: boolean;
  failures: number[];
  samples: Sample[];
}

/** Observations made by this director only. Never infer failure counts from a downtime percentage. */
export class RideWatch {
  private history = new Map<number, RecordEntry>();
  private park = "";
  private last = -1;

  report(grid: TileGrid, rides: RideSummary[], snapshot: ParkSnapshot) {
    const tick = snapshot.date.ticksElapsed;
    if (snapshot.parkName !== this.park || tick < this.last) this.history.clear();
    this.last = tick;
    this.park = snapshot.parkName;
    const active = new Set(rides.map((r) => r.id));
    for (const id of this.history.keys()) if (!active.has(id)) this.history.delete(id);
    const access = rideAccess(grid);
    const rows: { priority: number; text: string }[] = [];
    for (const r of rides) {
      const issues: string[] = [];
      let priority = 0;
      const flag = (rank: number, issue: string) => {
        priority = Math.max(rank, priority);
        issues.push(issue);
      };
      if (r.crashed) flag(6, "crashed");
      if (r.brokenDown) flag(5, "broken, dispatch a mechanic");
      if (r.status === "closed") flag(1, "closed");
      if (r.classification === "ride") {
        let h = this.history.get(r.id);
        if (!h || h.type !== r.type || (h.samples.at(-1)?.customers ?? 0) > r.totalCustomers) {
          h = { type: r.type, broken: false, failures: [], samples: [] };
          this.history.set(r.id, h);
        }
        if (r.brokenDown && !h.broken) h.failures.push(tick);
        h.broken = !!r.brokenDown;
        h.failures = h.failures.filter((t) => tick - t <= 16384);
        if (h.failures.length >= 2) flag(4, h.failures.length + " observed breakdowns this past month");
        if (r.downtime >= 20) flag(3, r.downtime + "% downtime");
        if (r.maintenance && r.maintenance.reliability < 50) flag(3, r.maintenance.reliability + "% reliable");
        const running = snapshot.parkOpen && r.status === "open" && !r.brokenDown && !r.crashed;
        if (!running) h.samples = [];
        else if (!h.samples.length || tick - h.samples.at(-1)!.tick >= 256) {
          h.samples.push({ tick, customers: r.totalCustomers });
          h.samples = h.samples.filter((s) => tick - s.tick <= 8192);
        }
        const first = h.samples[0];
        const target = queueTarget(r.type, r.operation?.numCarsPerTrain);
        // Loading and unloading may be at separate stations.
        if (!r.stations.some((s) => s.hasEntrance)) flag(4, "missing entrance building");
        if (!r.stations.some((s) => s.hasExit)) flag(4, "missing exit building");
        for (const st of r.stations) {
          const { entranceOK, exitOK, queue } = access(r.id, st);
          const label = "station " + (st.stationIndex ?? 0) + " ";
          if (st.entrance && !entranceOK) flag(4, label + "entrance unreachable");
          if (st.exit?.direction !== undefined && !exitOK) flag(5, label + "exit has no return route");
          if (running && entranceOK && (st.queueMinutes ?? 0) >= 10) {
            flag(2, label + st.queueMinutes + " min wait, " + queue.length + " queue tiles");
            if (first && tick - first.tick >= 4096 && r.totalCustomers - first.customers < 5)
              flag(3, "low throughput (" + (r.totalCustomers - first.customers) + " served during observation)");
          } else if (entranceOK && queue.length < Math.ceil(target / 2)) {
            flag(1, label + "short queue " + queue.length + "/" + target + " tiles");
          }
        }
      }
      if (issues.length) rows.push({ priority, text: "#" + r.id + " " + r.name + " — " + issues.join(", ") });
    }
    return rows.sort((a, b) => b.priority - a.priority).map((r) => r.text);
  }
}
