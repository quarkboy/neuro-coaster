import { PERSISTENT_LITTER_TICKS, type GuestsSummary, type StaffSummary, type ZoneSummary } from "@neuro-coaster/protocol";
import { key, sameSector } from "./handyman.ts";

type Sample = { tick: number; swept: number; bins: number };

// Keep one bounded, game-time window per worker. A new park, a rewind,
// a replaced worker or a reset counter invalidates earlier observations.
export class CleaningHistory {
  private samples = new Map<number, Sample[]>();
  private park?: string;

  report(park: string, tick: number, guests: GuestsSummary, staff: StaffSummary[], zones: ZoneSummary[]) {
    if (this.park !== park) this.samples.clear();
    this.park = park;
    const visible = [...(guests.litter ?? [])].sort((a,b) => (b.observedTicks ?? 0) - (a.observedTicks ?? 0));
    const persistent = visible.filter(p => (p.observedTicks ?? 0) >= PERSISTENT_LITTER_TICKS);
    const unassigned = new Set(persistent);
    const workers = new Map<number, { persistent: number; elapsed: number; sweeps: number; bins: number }>();
    for (const s of staff) {
      if (s.staffType !== "handyman") continue;
      const tiles = new Set(s.patrol?.map(key));
      const backlog = persistent.filter(p => (s.orders & 1) && tiles.has(key(p)));
      for (const p of backlog) unassigned.delete(p);
      const now = { tick, swept: s.litterSwept ?? 0, bins: s.binsEmptied ?? 0 };
      const history = this.samples.get(s.id) ?? [];
      const last = history.at(-1);
      if (last && (tick < last.tick || now.swept < last.swept || now.bins < last.bins)) history.length = 0;
      while (history.length && tick - history[0].tick > PERSISTENT_LITTER_TICKS) history.shift();
      if (!history.length || tick - history.at(-1)!.tick >= 256) history.push(now);
      this.samples.set(s.id, history);
      const first = history[0];
      workers.set(s.id, { persistent: backlog.length, elapsed: tick - first.tick,
        sweeps: now.swept - first.swept, bins: now.bins - first.bins });
    }
    for (const id of this.samples.keys()) if (!workers.has(id)) this.samples.delete(id);
    const hotspots = zones.flatMap(z => {
      const items = visible.filter(p => sameSector(p, z));
      return items.length ? [{ id: z.id, count: items.length, example: items[0] }] : [];
    }).sort((a,b) => b.count - a.count).slice(0,3);
    return { persistent: persistent.length, unassigned: unassigned.size, workers, hotspots };
  }
}
