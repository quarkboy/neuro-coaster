import type {
  GuestsSummary,
  ParkSnapshot,
  RideSummary,
  ZoneSummary,
} from "@neuro-coaster/protocol";
import type { TileGrid } from "./tile-grid.ts";
import { clusterZones } from "./zones.ts";

/** Loading and unloading platforms can be at different stations. */
export function rideDoors(ride: RideSummary) {
  return {
    entrance: ride.stations.some(s => s.hasEntrance),
    exit: ride.stations.some(s => s.hasExit),
  };
}

export interface ParkBottleneck {
  severity: "info" | "warning" | "critical";
  kind:
    | "closed_park"
    | "low_cash"
    | "unconnected_ride"
    | "closed_ride"
    | "hungry_guests"
    | "thirsty_guests"
    | "toilet_need"
    | "lost_guests"
    | "tired_guests"
    | "nauseous_guests";
  message: string;
  rideId?: number;
}

export interface ParkAnalysis {
  cashHeadroom: number;
  zones: ZoneSummary[];
  bottlenecks: ParkBottleneck[];
}

export function analyzePark(
  snapshot: ParkSnapshot,
  rides: RideSummary[],
  guests: GuestsSummary,
  grid: TileGrid,
): ParkAnalysis {
  const zones = clusterZones(grid, rides, guests.heatCells);
  const bottlenecks: ParkBottleneck[] = [];
  const cashHeadroom = snapshot.cash + Math.max(0, snapshot.maxBankLoan - snapshot.bankLoan);

  if (!snapshot.parkOpen) {
    bottlenecks.push({
      severity: "critical",
      kind: "closed_park",
      message: "Park closed.",
    });
  }

  if (!snapshot.attendance?.noMoney && snapshot.cash < 5000) {
    bottlenecks.push({
      severity: cashHeadroom < 5000 ? "critical" : "warning",
      kind: "low_cash",
      message: "Cash is low.",
    });
  }

  for (const r of rides) {
    if (r.classification === "ride") {
      const doors = rideDoors(r);
      if (!doors.entrance || !doors.exit) {
        bottlenecks.push({
          severity: "warning",
          kind: "unconnected_ride",
          rideId: r.id,
          message: `Ride "${r.name}" (#${r.id}) is missing an entrance or exit.`,
        });
      }
    }
    if (r.status === "closed") {
      bottlenecks.push({
        severity: "info",
        kind: "closed_ride",
        rideId: r.id,
        message: `"${r.name}" (#${r.id}) is closed.`,
      });
    }
  }

  if (guests.totalInPark >= 10) {
    const ratio = (n: number): number => n / guests.totalInPark;
    if (ratio(guests.hungryCount) > 0.2) {
      bottlenecks.push({
        severity: "warning",
        kind: "hungry_guests",
        message: `${guests.hungryCount}/${guests.totalInPark} guests are hungry.`,
      });
    }
    if (ratio(guests.thirstyCount) > 0.2) {
      bottlenecks.push({
        severity: "warning",
        kind: "thirsty_guests",
        message: `${guests.thirstyCount}/${guests.totalInPark} guests are thirsty.`,
      });
    }
    if (ratio(guests.toiletCount) > 0.15) {
      bottlenecks.push({
        severity: "warning",
        kind: "toilet_need",
        message: `${guests.toiletCount}/${guests.totalInPark} guests need a restroom.`,
      });
    }
    if (ratio(guests.lostCount) > 0.1) {
      bottlenecks.push({
        severity: "warning",
        kind: "lost_guests",
        message: `${guests.lostCount}/${guests.totalInPark} guests report navigation trouble.`,
      });
    }
    if (ratio(guests.tiredCount) > 0.25) {
      bottlenecks.push({
        severity: "info",
        kind: "tired_guests",
        message: `${guests.tiredCount}/${guests.totalInPark} guests have low energy.`,
      });
    }
    if (ratio(guests.nauseousCount) > 0.15) {
      bottlenecks.push({
        severity: "info",
        kind: "nauseous_guests",
        message: `${guests.nauseousCount}/${guests.totalInPark} guests feel nauseous.`,
      });
    }
  }

  return { cashHeadroom, zones, bottlenecks };
}
