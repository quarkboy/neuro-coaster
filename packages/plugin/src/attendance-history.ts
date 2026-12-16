import { TICKS_PER_WEEK } from "@neuro-coaster/protocol";
import type { AttendanceWeek, CampaignRow } from "@neuro-coaster/protocol";

type VisitCounter = { id: number; name: string; type: number; totalCustomers: number; price: number };
type Sample = {
  tick: number; admissions: number; guests: number; rating: number; weather: string;
  open: boolean; fee: number; rides: number; campaigns?: CampaignRow[];
};

function campaignKey(rows?: CampaignRow[]) {
  return rows?.map(c => c.type + "/" + c.rideId).sort().join(",");
}

// Sample on game time independent of SDK requests, pauses and motor jobs.
export class AttendanceHistory {
  weeks: AttendanceWeek[] = [];
  private start?: Sample;
  private last?: Sample;
  private customers = new Map<number, VisitCounter>();
  private changes = new Set<string>();

  observe(now: Sample, counters: () => VisitCounter[]) {
    const last = this.last;
    this.last = now;
    if (!this.start || !last || now.tick < last.tick || now.admissions < last.admissions ||
        now.tick - this.start.tick > TICKS_PER_WEEK) {
      this.weeks = [];
      this.changes.clear();
      this.start = now;
      this.customers = new Map(counters().map(r => [r.id, r]));
      return;
    }
    const start = this.start;
    if (campaignKey(now.campaigns) !== campaignKey(start.campaigns)) this.changes.add("ads");
    if (now.weather !== start.weather) this.changes.add("weather");
    if (now.fee !== start.fee) this.changes.add("entry fee");
    if (now.rides !== start.rides) this.changes.add("rides");
    if (!start.open || !now.open) this.changes.add("park closed");
    if (Math.abs(now.rating - start.rating) >= 30) this.changes.add("rating");
    if (now.tick - start.tick < TICKS_PER_WEEK) return;

    const current = counters();
    const popular = current.flatMap(r => {
      const old = this.customers.get(r.id);
      if (!old || old.type !== r.type || old.name !== r.name || r.totalCustomers < old.totalCustomers) return [];
      if (old.price !== r.price) this.changes.add("ride prices");
      const visits = r.totalCustomers - old.totalCustomers;
      return visits ? [{ id: r.id, name: r.name, visits }] : [];
    }).sort((a,b) => b.visits - a.visits).slice(0, 3);
    this.weeks.push({
      entries: now.admissions - start.admissions, net: now.guests - start.guests,
      guests: now.guests, rating: now.rating, campaigns: start.campaigns,
      changes: [...this.changes], popular,
    });
    if (this.weeks.length > 8) this.weeks.shift();
    this.customers = new Map(current.map(r => [r.id, r]));
    this.start = now;
    this.changes.clear();
  }
}
