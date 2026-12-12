import { RideType } from "@neuro-coaster/protocol";

// Soft targets in tiles. Batch rides need room for a boarding cycle,
// while single-file attractions benefit less from a deep queue.
export const TRANSPORT_QUEUE = 6;
export const CUSTOM_COASTER_QUEUE = 10;

export function queueTarget(rideType: number, carsPerTrain?: number): number {
  switch (rideType) {
    case RideType.SPIRAL_SLIDE: return 2;
    case RideType.MINIATURE_RAILWAY:
    case RideType.MONORAIL:
    case RideType.SUSPENDED_MONORAIL:
    case RideType.LIFT:
    case RideType.CHAIRLIFT: return TRANSPORT_QUEUE;
    case RideType.MAZE:
    case RideType.MINI_GOLF:
    case RideType.BOAT_HIRE:
    case RideType.SPACE_RINGS:
    case RideType.CROOKED_HOUSE: return 4;
    case RideType.HAUNTED_HOUSE:
    case RideType.MOTION_SIMULATOR: return 5;
    case RideType.CAR_RIDE:
    case RideType.MONSTER_TRUCKS:
    case RideType.GHOST_TRAIN:
    case RideType.MINI_HELICOPTERS:
    case RideType.MONORAIL_CYCLES:
    case RideType.SUBMARINE_RIDE:
    case RideType.MERRY_GO_ROUND:
    case RideType.DODGEMS:
    case RideType.FLYING_SAUCERS:
    case RideType.MAGIC_CARPET:
    case RideType.SWINGING_INVERTER_SHIP: return 6;
    case RideType.DINGHY_SLIDE:
    case RideType.LOG_FLUME:
    case RideType.RIVER_RAPIDS:
    case RideType.RIVER_RAFTS:
    case RideType.GO_KARTS:
    case RideType.TWIST:
    case RideType.SWINGING_SHIP:
    case RideType.TOP_SPIN:
    case RideType.CINEMA_3D:
    case RideType.CIRCUS: return 8;
    case RideType.ENTERPRISE:
    case RideType.FERRIS_WHEEL: return 10;
    default:
      // Saved designs give us train length, but not seats per car.
      return carsPerTrain ? Math.max(6, Math.min(14, carsPerTrain * 2)) : CUSTOM_COASTER_QUEUE;
  }
}

// Prefer enough waiting room, then avoid spending on excess path.
export function queuePenalty(length: number, target: number): number {
  return length < target ? (target - length) * 5 : length - target;
}

/** Look past undersized queues without routing an entire park up front. */
export function* rankQueueSites<T extends { site: { score: number }; plan: { queueTiles: number } }>(
  sites: Iterable<T>,
  target: number,
): Generator<T> {
  const pending: T[] = [];
  for (const candidate of sites) {
    const { site, plan } = candidate;
    const penalty = queuePenalty(plan.queueTiles, target);
    pending.push({ ...candidate, site: { ...site, score: site.score - penalty } });
    pending.sort((a, b) => b.site.score - a.site.score);
    // Site candidates arrive in descending score order. Once a score
    // beats the next unadjusted upper bound, it is safe to emit it.
    while (pending.length && (pending.length >= 5 || pending[0]!.site.score >= site.score)) {
      yield pending.shift()!;
    }
  }
  yield* pending;
}
