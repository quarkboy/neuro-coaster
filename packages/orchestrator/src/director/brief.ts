import { RideType, PERSISTENT_LITTER_TICKS, type ParkSnapshot } from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { ParkBottleneck } from "../world/analyzer.ts";
import { coasterEntries, coasterGoal } from "./scenario.ts";

export type BriefState = Pick<ParkSnapshot, "rating" | "guests"> & {
  park?: string;
  tick?: number;
  objective?: string;
  qualified?: number;
  target?: number;
  persistent?: number;
  alerts?: Set<string>;
};

export function qualifiedCount(world: DirectorWorldView) {
  return new Set(coasterEntries(world).filter(r => r.qualifies).map(r => r.ride.operation!.objectIndex)).size;
}

function alertKey(b: ParkBottleneck) {
  return b.kind + "/" + (b.rideId ?? "");
}

function alerts(world: DirectorWorldView) {
  const list = [...world.analysis.bottlenecks];
  const { totalInPark, topThoughts } = world.guests;
  const sick = topThoughts.find(t => t.type === "sick")?.count ?? 0;
  if (totalInPark >= 10 && sick >= totalInPark / 10 && !list.some(b => b.kind === "nauseous_guests")) {
    list.push({ severity: "warning", kind: "nauseous_guests", message: sick + " guests report feeling sick." });
  }
  return list;
}

export function designatedCount(world: DirectorWorldView) {
  const goal = world.snapshot.scenario;
  const minimum = goal.objectiveExcitement;
  if (goal.objectiveType !== "finish5Rollercoasters" || minimum === undefined ||
      !world.rides.some(r => r.indestructibleTrack !== undefined)) return undefined;
  const entries = new Set(world.research.inventedRides.filter(r => r.category === "rollercoaster").map(r => r.objectIndex));
  return world.rides.filter(r => r.indestructibleTrack && r.operation && entries.has(r.operation.objectIndex) &&
    r.status !== "closed" && r.excitement >= minimum).length;
}

export function briefState(world: DirectorWorldView): BriefState {
  const s = world.snapshot;
  return { rating: s.rating, guests: s.guests, park: s.parkName, tick: s.date.ticksElapsed,
    objective: s.scenario.objectiveType, qualified: coasterGoal(s) ? qualifiedCount(world) : designatedCount(world),
    target: coasterGoal(s) ? 10 : 5,
    persistent: world.sanitation?.persistent, alerts: new Set(alerts(world).map(alertKey)) };
}

export function changes(now: BriefState, prior: BriefState) {
  const parts: string[] = [];
  for (const field of ["rating", "guests", "persistent"] as const) {
    const a = prior[field], b = now[field];
    if (a === undefined || b === undefined || a === b) continue;
    parts.push(field === "persistent" ? "persistent litter " + a + " → " + b :
      field + " " + (b > a ? "+" : "") + (b - a));
  }
  if (now.qualified !== undefined && prior.qualified !== undefined && now.objective === prior.objective) {
    if (now.qualified !== prior.qualified) parts.push("qualifying entries " + prior.qualified + " → " + now.qualified);
    else if (now.target !== undefined && now.qualified < now.target && now.tick !== undefined && prior.tick !== undefined && now.tick - prior.tick >= PERSISTENT_LITTER_TICKS)
      parts.push("no net gain in qualifying entries");
  }
  return "Since last brief, " + (parts.join(", ") || "rating and guest count unchanged") + ".";
}

const services: Partial<Record<ParkBottleneck["kind"], [number, string]>> = {
  hungry_guests: [RideType.FOOD_STALL, "food stalls"],
  thirsty_guests: [RideType.DRINK_STALL, "drink stalls"],
  toilet_need: [RideType.TOILETS, "toilets"],
  nauseous_guests: [RideType.FIRST_AID, "first aid rooms"],
};

export function briefAlerts(world: DirectorWorldView, prior?: BriefState) {
  const ranked = alerts(world).map(b => {
    const service = services[b.kind];
    const missing = service && !world.rides.some(r => r.type === service[0] && r.status === "open");
    const repeated = prior?.alerts?.has(alertKey(b));
    const score = { critical: 100, warning: 10, info: 0 }[b.severity] +
      (repeated ? 4 : 0) + (missing ? 3 : 0);
    const text = (repeated ? "Still: " : "") + b.message + (missing ? " No open " + service[1] + "." : "");
    return { score, text };
  }).sort((a,b) => b.score - a.score);
  const selected = ranked.slice(0, 3).map(({ text }) => text.length > 96 ? text.slice(0, 95) + "…" : text);
  return selected.join(" | ");
}
