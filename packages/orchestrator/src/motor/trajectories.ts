import type { MotorCursor, MotorSegment, ScreenXY } from "@neuro-coaster/protocol";

/**
 * Pure cursor kinematics: how long a move takes, what curve it follows, and
 * how `motorSpeed` stretches or removes the time. No I/O, so every number the
 * viewer sees can be unit-tested.
 */

/** Uniform random in [0, 1). Injected so tests can fix it. */
export type Rng = () => number;

/** Timings at `motorSpeed = 1`, in milliseconds. */
export const MOTOR_TIMING = {
  hoverMinMs: 60,
  hoverMaxMs: 130,
  pressMs: 60,
  releaseMs: 40,
  /** Shorter press for repeated build clicks, which have no hover or release pause. */
  quickPressMs: 40,
  readPauseMs: 800,
} as const;

/** Longest jump that is still a single smooth arc; beyond it the cursor may overshoot and settle. */
export const OVERSHOOT_MIN_DISTANCE = 300;

/** Divides a duration by the speed. Speed 0 (or less) means "no time at all". */
export function scaleMs(ms: number, speed: number): number {
  return speed > 0 ? ms / speed : 0;
}

/** Minimum-jerk position profile: starts and ends with zero velocity and acceleration. */
export function minimumJerk(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * c * (10 - 15 * c + 6 * c * c);
}

export function quadraticBezier(from: ScreenXY, control: ScreenXY, to: ScreenXY, t: number): ScreenXY {
  const inv = 1 - t;
  return {
    x: inv * inv * from.x + 2 * inv * t * control.x + t * t * to.x,
    y: inv * inv * from.y + 2 * inv * t * control.y + t * t * to.y,
  };
}

export function distance(a: ScreenXY, b: ScreenXY): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Fitts's-Law travel time at speed 1: farther and smaller targets take longer, within human bounds. */
export function fittsDurationMs(dist: number, targetWidth: number): number {
  const width = Math.max(1, targetWidth);
  const raw = 130 + 18 * Math.log2(Math.max(0, dist) / width + 1);
  return Math.min(440, Math.max(140, raw));
}

export interface CursorPathOptions {
  /** Size of the thing being aimed at, in pixels. */
  targetWidth?: number;
  speed: number;
  rng?: Rng;
  /** Cursor shape for the whole path. */
  cursor?: MotorCursor;
}

/**
 * Legs that take the cursor from `from` to `to`: one arc bowed 4–12% of the
 * distance to a random side, and on some long jumps a small overshoot followed
 * by a short settle. At speed 0 it is a single instant leg.
 */
export function planCursorPath(from: ScreenXY, to: ScreenXY, options: CursorPathOptions): MotorSegment[] {
  const rng = options.rng ?? Math.random;
  const withCursor = (segment: MotorSegment): MotorSegment =>
    options.cursor ? { ...segment, cursor: options.cursor } : segment;

  const dist = distance(from, to);
  if (options.speed <= 0) {
    return [withCursor({ x: to.x, y: to.y, durationMs: 0 })];
  }
  if (dist < 1) {
    return options.cursor ? [withCursor({ x: to.x, y: to.y, durationMs: 0 })] : [];
  }

  const dirX = (to.x - from.x) / dist;
  const dirY = (to.y - from.y) / dist;
  const side = rng() < 0.5 ? -1 : 1;
  const bow = dist * (0.04 + rng() * 0.08) * side;
  const total = scaleMs(fittsDurationMs(dist, options.targetWidth ?? 24), options.speed);

  const arcTo = (end: ScreenXY, durationMs: number): MotorSegment =>
    withCursor({
      x: end.x,
      y: end.y,
      durationMs,
      // Perpendicular to the direction of travel, at the midpoint.
      controlX: (from.x + end.x) / 2 - dirY * bow,
      controlY: (from.y + end.y) / 2 + dirX * bow,
      easing: "minimum_jerk",
    });

  if (dist > OVERSHOOT_MIN_DISTANCE && rng() < 0.3) {
    const past = 6 + rng() * 8;
    const overshoot = { x: to.x + dirX * past, y: to.y + dirY * past };
    return [
      arcTo(overshoot, total * 0.85),
      withCursor({ x: to.x, y: to.y, durationMs: scaleMs(70 + rng() * 40, options.speed), easing: "ease_out" }),
    ];
  }
  return [arcTo(to, total)];
}

/** Total playing time of a path. */
export function pathDurationMs(path: MotorSegment[]): number {
  return path.reduce((sum, segment) => sum + segment.durationMs, 0);
}

/** The short pause a person makes over a target before clicking it. */
export function hoverDwellMs(speed: number, rng: Rng = Math.random): number {
  return scaleMs(MOTOR_TIMING.hoverMinMs + rng() * (MOTOR_TIMING.hoverMaxMs - MOTOR_TIMING.hoverMinMs), speed);
}

/** How long a camera glide over `screenDistance` pixels takes. */
export function panDurationMs(screenDistance: number, speed: number): number {
  return scaleMs(Math.min(1400, Math.max(400, 450 + screenDistance * 0.6)), speed);
}
