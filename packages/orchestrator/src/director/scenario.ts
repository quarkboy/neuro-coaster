import type { DirectorWorldView } from "../world/world-view.ts";
import { TICKS_PER_MONTH } from "@neuro-coaster/protocol";
import type { ParkSnapshot, RideSummary, ResearchSummary } from "@neuro-coaster/protocol";
import { formatDollars as money } from "./currency.ts";

const restrictions: Record<string, string> = {
  forbidLandscapeChanges: "no landscaping", forbidTreeRemoval: "no tree removal",
  forbidMarketingCampaigns: "no advertising", forbidHighConstruction: "local height cap",
  preferMoreIntenseRides: "guests prefer high intensity", preferLessIntenseRides: "guests prefer gentle rides",
};

export function ruleBrief(s: ParkSnapshot) {
  const r = s.rules;
  if (!r) return "";
  const model = !r.gatePrice && !r.ridePrices ? "no money" :
    r.gatePrice && r.ridePrices ? "gate and tickets" : r.gatePrice ? "paid admission, free rides" : "free admission, paid rides";
  return [model, ...r.restrictions.map(k => restrictions[k] ?? k)].join(", ");
}

export function monthlyNet(m: NonNullable<ParkSnapshot["ledger"]>[number]) {
  return m.shopSales + m.shopStock + m.foodSales + m.foodStock;
}

export function ledger(s: ParkSnapshot) {
  return (s.ledger ?? []).map((m, i) => {
    const net = monthlyNet(m);
    const goal = s.scenario.objectiveMonthlyIncome;
    const income = s.scenario.objectiveType === "monthlyRideIncome" ? m.tickets : net;
    const gap = goal ? " | " + money(Math.max(0,goal - income)) + " short of monthly target" : "";
    const balance = m.gate === undefined || m.running === undefined || m.wages === undefined ||
      m.marketing === undefined || m.research === undefined || m.interest === undefined ? "" :
      "\nGate " + money(m.gate) + " | running " + money(m.running) + " | wages " + money(m.wages) +
      " | ads " + money(m.marketing) + " | research " + money(m.research) + " | interest " + money(m.interest) +
      " | net before construction and land " + money(net+m.tickets+m.gate+m.running+m.wages+m.marketing+m.research+m.interest);
    return (i ? "Last full month" : "Month to date") + " | ride tickets " + money(m.tickets) +
      " | shops " + money(m.shopSales) + " stock " + money(m.shopStock) +
      " | food/drink " + money(m.foodSales) + " stock " + money(m.foodStock) + " | combined net " + money(net) + gap + balance;
  });
}

export function coasterGoal(s: ParkSnapshot) {
  if (s.scenario.objectiveType === "10RollercoastersLength")
    return { min: 700, length: s.scenario.objectiveLength };
  if (s.scenario.objectiveType === "10Rollercoasters") return { min: 600, length: 0 };
}

/** The names of the ride objects research files under roller coasters, by object index. */
export function coasterObjects(research: ResearchSummary) {
  return new Map(research.inventedRides.filter(r => r.category === "rollercoaster").map(r => [r.objectIndex, r.name]));
}

export function coasterEntries(world: DirectorWorldView) {
  const goal = coasterGoal(world.snapshot);
  if (!goal) return [];
  const entries = coasterObjects(world.research);
  return world.rides.filter(r => r.operation && entries.has(r.operation.objectIndex)).map(ride => ({
    ride,
    qualifies: ride.status === "open" && ride.excitement >= goal.min && goal.length !== undefined &&
      (ride.lengthMetres ?? 0) >= goal.length,
  }));
}

/** Coaster objects that already count towards the goal. A second ride of one adds nothing. */
export function qualifiedEntries(world: DirectorWorldView) {
  return new Set(coasterEntries(world).filter(e => e.qualifies).map(e => e.ride.operation!.objectIndex));
}

export function siteRecovery(world: DirectorWorldView) {
  const ids = coasterEntries(world).filter(({ ride, qualifies }) =>
    !qualifies && ride.status === "open" && ride.excitement >= 0).slice(0, 4).map(({ ride }) => "#" + ride.id);
  return ids.length ? " Review tested coasters missing the goal (" + ids.join(", ") +
    ") in inspect_park scenario before clearing more land." : "";
}

// Use elapsed game time, not report count. A long test is a reason to
// investigate, never proof that the train stalled.
export class CoasterTestWatch {
  private since = new Map<string, number>();
  private park = "";
  private last = -1;
  observe(world: DirectorWorldView) {
    const now = world.snapshot.date.ticksElapsed;
    if (now < this.last || this.park !== world.snapshot.parkName) this.since.clear();
    this.last = now;
    this.park = world.snapshot.parkName;
    const next = new Map<string, number>();
    const overdue: number[] = [];
    const coasterIds = coasterObjects(world.research);
    for (const r of world.rides) {
      if (r.id === world.constructionRideId || !r.operation || !coasterIds.has(r.operation.objectIndex)) continue;
      if (r.excitement >= 0 || !["open", "testing"].includes(r.status) || r.crashed || r.brokenDown) continue;
      const key = [r.id, r.name, r.operation?.objectIndex, r.operation?.numTrains, r.operation?.numCarsPerTrain].join("/");
      const start = this.since.get(key) ?? now;
      next.set(key, start);
      if (now - start >= TICKS_PER_MONTH) overdue.push(r.id);
    }
    this.since = next;
    return overdue;
  }
}

export function challenge(s: ParkSnapshot, rides: RideSummary[], research: ResearchSummary) {
  const goal = coasterGoal(s);
  if (!goal) return [];
  const { min, length } = goal;
  const entries = coasterObjects(research);
  const used = new Set<number>();
  const rows: string[] = [];
  for (const r of rides) {
    const entry = r.operation?.objectIndex;
    if (entry === undefined || !entries.has(entry)) continue;
    const reasons = [];
    if (r.status !== "open") reasons.push("open required");
    if (r.excitement < min) reasons.push(r.excitement < 0 ? "untested" : "low excitement");
    if (r.excitement < 0) reasons.push("distance provisional");
    else if (length === undefined || (length && (r.lengthMetres ?? 0) < length)) reasons.push("check length");
    if (used.has(entry)) reasons.push("duplicate");
    if (!reasons.length) used.add(entry);
    rows.push(`#${r.id} ${r.name} (${entries.get(entry)}) E=${r.excitement < 0 ? "?" : (r.excitement/100).toFixed(2)} ${r.lengthMetres ?? "?"}m — ${reasons.join(", ") || "counts"}`);
  }
  return [`Qualifying distinct coaster entries: ${used.size}/10. ${Math.max(0,10-used.size)} still needed.`, ...rows];
}

export function pace(s: ParkSnapshot) {
  const o = s.scenario;
  if (o.objectiveType === "guestsAndRating" && s.rules) {
    if (!s.date.month && s.date.year === 1) return "Opening month grace period.";
    return s.rules.warningDays ? `Below 700 for ${s.rules.warningDays} days. Recover before day 29 (${29-s.rules.warningDays} days left).` : "No active rating countdown.";
  }
  if (o.objectiveType === "repayLoanAndParkValue")
    return `Cash after full repayment ${money(s.cash-s.bankLoan)}. Remaining value gap ${money(Math.max(0,o.objectiveParkValue-s.parkValue))}.`;
  const months = 8*(o.objectiveYear-s.date.year+1)-s.date.month-s.date.monthTicks/65536;
  if (months <= 0 || s.scenario.status !== "inProgress") return "";
  if (o.objectiveType === "guestsBy") return `Need about ${Math.ceil(Math.max(0,o.objectiveGuests-s.guests)/(4*months))} net guests/week. Maintain rating through deadline.`;
  if (o.objectiveType === "parkValueBy") return "Required average monthly value gain " + money(Math.ceil(Math.max(0,o.objectiveParkValue-s.parkValue)/months));
  return "";
}
