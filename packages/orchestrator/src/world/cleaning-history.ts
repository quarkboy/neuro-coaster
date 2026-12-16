import { PERSISTENT_LITTER_TICKS, pointKey, type GuestsSummary, type StaffSummary, type ZoneSummary } from "@neuro-coaster/protocol";
import { inZone } from "./sectors.ts";

type Sample = { tick: number; swept: number; bins: number; patrol: string; backlog: number };
type Sector = { count: number; ids: Set<number> };
type Snapshot = { tick: number; persistent: number; sectors: Map<string, Sector> };
/** Trends compare against a sample at most this old, and at least three quarters of it. */
const WINDOW_TICKS = PERSISTENT_LITTER_TICKS;
const MIN_TREND_TICKS = WINDOW_TICKS * 0.75;
const SAMPLE_TICKS = 256;

// Keep one bounded, game-time window per worker. A new park, a rewind,
// a replaced worker or a reset counter invalidates earlier observations.
export class CleaningHistory {
  private samples = new Map<number, Sample[]>();
  private park?: string;
  private lastTick = -1;
  private snapshots: Snapshot[] = [];

  report(park: string, tick: number, guests: GuestsSummary, staff: StaffSummary[], zones: ZoneSummary[]) {
    if (this.park !== park || tick < this.lastTick || tick - this.lastTick > WINDOW_TICKS) {
      this.samples.clear();
      this.snapshots = [];
    }
    this.lastTick = tick;
    this.park = park;
    const visible = [...(guests.litter ?? [])].sort((a,b) => (b.observedTicks ?? 0) - (a.observedTicks ?? 0));
    const persistent = visible.filter(p => (p.observedTicks ?? 0) >= PERSISTENT_LITTER_TICKS);
    const unassigned = new Set(persistent);
    const workers = new Map<number, { persistent: number; elapsed: number; sweeps: number; bins: number; previousBacklog?: number }>();
    for (const s of staff) {
      if (s.staffType !== "handyman") continue;
      const tiles = new Set(s.patrol?.map(pointKey));
      const backlog = persistent.filter(p => (s.orders & 1) && tiles.has(pointKey(p)));
      for (const p of backlog) unassigned.delete(p);
      const now = { tick, patrol: [...tiles].sort().join("|") + ":" + s.orders, backlog: backlog.length, swept: s.litterSwept ?? 0, bins: s.binsEmptied ?? 0 };
      const history = this.samples.get(s.id) ?? [];
      const last = history.at(-1);
      if (last && (now.patrol !== last.patrol || now.swept < last.swept || now.bins < last.bins)) history.length = 0;
      while (history.length && tick - history[0].tick > WINDOW_TICKS) history.shift();
      if (!history.length || tick - history.at(-1)!.tick >= SAMPLE_TICKS) history.push(now);
      this.samples.set(s.id, history);
      const first = history[0];
      workers.set(s.id, { persistent: backlog.length, elapsed: tick - first.tick,
        ...(tick - first.tick >= MIN_TREND_TICKS ? { previousBacklog: first.backlog } : {}),
        sweeps: now.swept - first.swept, bins: now.bins - first.bins });
    }
    for (const id of this.samples.keys()) if (!workers.has(id)) this.samples.delete(id);
    // Sample by game time. A new observation in the same sector distinguishes
    // recurring mess from a single old pile that has never been swept.
    while (this.snapshots.length && tick - this.snapshots[0].tick > WINDOW_TICKS) this.snapshots.shift();
    const oldest = this.snapshots[0];
    const prior = oldest && tick - oldest.tick >= MIN_TREND_TICKS ? oldest : undefined;
    const sectors = new Map<string, Sector>();
    const hotspots = zones.flatMap(z => {
      const items = visible.filter(p => inZone(p, z));
      if (!items.length) return [];
      const sector = pointKey({ x: z.centerX, y: z.centerY });
      const ids = new Set(items.flatMap(p => p.observationId == null ? [] : [p.observationId]));
      sectors.set(sector, { count: items.length, ids });
      const earlier = prior?.sectors.get(sector);
      // Observation IDs travel with litter, independently of patrol boundaries.
      // A disappearance can also be caused by path edits, so call it "gone".
      const gone = earlier && [...earlier.ids].filter(id => !ids.has(id)).length;
      const recurring = earlier && earlier.count >= 3 && items.length >= 3 &&
        [...ids].some(id => !earlier.ids.has(id));
      const old = items.filter(p => (p.observedTicks ?? 0) >= PERSISTENT_LITTER_TICKS).length;
      const vomit = items.filter(p => p.vomit).length;
      return [{ id: z.id, count: items.length, example: items[0],
        ...(earlier ? { gone, previous: earlier.count } : {}), ...(old ? { old } : {}), ...(recurring ? { recurring } : {}), ...(vomit ? { vomit } : {}) }];
    }).sort((a,b) => (b.old ?? 0) - (a.old ?? 0) || Number(!!b.recurring) - Number(!!a.recurring) ||
      b.count - a.count).slice(0,3);
    if (!this.snapshots.length || tick - this.snapshots.at(-1)!.tick >= SAMPLE_TICKS) {
      this.snapshots.push({ tick, persistent: persistent.length, sectors });
    }
    return { persistent: persistent.length, unassigned: unassigned.size, workers, hotspots,
      ...(prior ? { previousPersistent: prior.persistent } : {}) };
  }
}
