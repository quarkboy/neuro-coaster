import { HEAT_CELL_TILES, tileToWorld, type WorldXYZ } from "@neuro-coaster/protocol";
import type { MotorEngine } from "../motor/engine.ts";
import type { Rng } from "../motor/trajectories.ts";
import type { Stage } from "../stage/stage.ts";
import type { DirectorWorldView } from "../world/world-view.ts";

export interface PresenceDirectorOptions {
  stage: Stage;
  motor: MotorEngine;
  getWorld: () => DirectorWorldView | null;
  /** Read on every tick, so the setting can change while running. */
  enabled?: () => boolean;
  intervalMs?: number;
  /** Shortest time between two glances at something in the park. */
  glanceEveryMs?: number;
  /** How often a tick that may glance does. */
  glanceChance?: number;
  rng?: Rng;
  now?: () => number;
}

export type PresenceTick = "drifting" | "glanced" | "still";

/** How far the resting cursor wanders, in pixels. */
const DRIFT_RADIUS = 70;
/** Share of each screen edge a glance stays out of, where the toolbars are. */
const EDGE = 0.12;

/**
 * Keeps the cursor alive while nothing is being done with it: during the
 * model's thinking time it drifts a little where it was left, and now and
 * then moves over a ride or a busy spot that is on screen, as someone
 * looking around their park would.
 *
 * It never competes with real work. The drift runs inside the game (the
 * plugin's `motor_idle`) and ends with the first cursor request of anything
 * else; a glance is an idle task that the motor queue drops the moment a
 * real task is queued. Nothing here moves the camera or clicks.
 */
export class PresenceDirector {
  private readonly stage: Stage;
  private readonly motor: MotorEngine;
  private readonly getWorld: () => DirectorWorldView | null;
  private readonly enabled: () => boolean;
  private readonly intervalMs: number;
  private readonly glanceEveryMs: number;
  private readonly glanceChance: number;
  private readonly rng: Rng;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  /** Whether the plugin was last told to drift, and the motor activity seen at that time. */
  private drifting = false;
  private seenActivity = -1;
  private lastGlanceAt = -Infinity;
  private cursor = 0;
  private ticking = false;

  constructor(options: PresenceDirectorOptions) {
    this.stage = options.stage;
    this.motor = options.motor;
    this.getWorld = options.getWorld;
    this.enabled = options.enabled ?? (() => true);
    this.intervalMs = options.intervalMs ?? 2500;
    this.glanceEveryMs = options.glanceEveryMs ?? 9000;
    this.glanceChance = options.glanceChance ?? 0.4;
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => {});
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.drifting) {
      this.drifting = false;
      void this.motor.setIdle({ enabled: false }).catch(() => {});
    }
  }

  /** Whether the cursor is free for presence right now. */
  private free(): boolean {
    return (
      this.enabled() && this.motor.animating && !this.motor.busy && !this.motor.captured && this.stage.canIdle()
    );
  }

  /** Does one round; returns what the cursor is left doing. */
  async tick(): Promise<PresenceTick> {
    if (this.ticking) return "still";
    this.ticking = true;
    try {
      if (!this.free()) {
        // Whatever took the cursor has also ended the drift inside the game.
        this.drifting = false;
        return "still";
      }
      if (this.seenActivity !== this.motor.activity) {
        // Work came and went since the last look: the drift has to be started again.
        this.drifting = false;
        this.seenActivity = this.motor.activity;
      }

      const due = this.now() - this.lastGlanceAt >= this.glanceEveryMs;
      if (due && this.rng() < this.glanceChance && (await this.glance())) {
        this.lastGlanceAt = this.now();
        // The move ended the drift; pick it up again around the new spot.
        this.drifting = false;
        if (!this.free()) return "glanced";
        await this.drift();
        return "glanced";
      }
      if (!this.drifting) await this.drift();
      return "drifting";
    } finally {
      this.ticking = false;
    }
  }

  private async drift(): Promise<void> {
    await this.motor.setIdle({ enabled: true, radius: DRIFT_RADIUS });
    this.drifting = true;
  }

  /** Things worth a look, most interesting first. */
  pointsOfInterest(world: DirectorWorldView): WorldXYZ[] {
    const points: WorldXYZ[] = [];
    for (const ride of world.rides) {
      const station = ride.stations[0];
      if (station && ride.downtime > 0) points.push({ x: station.x, y: station.y, z: station.z });
    }
    for (const ride of world.rides) {
      const station = ride.stations[0];
      if (station && ride.status === "open" && ride.downtime <= 0) points.push({ x: station.x, y: station.y, z: station.z });
    }
    for (const cell of world.guests.heatCells.slice(0, 3)) {
      if (cell.count <= 0) continue;
      const centre = (index: number): number => tileToWorld(index * HEAT_CELL_TILES + HEAT_CELL_TILES / 2);
      points.push({ x: centre(cell.cellX), y: centre(cell.cellY), z: 0 });
    }
    return points;
  }

  /** Moves the cursor over the next point of interest that is on screen. False when there was none or work arrived. */
  private async glance(): Promise<boolean> {
    const world = this.getWorld();
    if (!world) return false;
    const points = this.pointsOfInterest(world);
    if (points.length === 0) return false;
    const projected = await this.motor.worldToScreen(points);
    if (!projected) return false;

    const { width, height } = projected.screen;
    for (let i = 0; i < points.length; i++) {
      const index = (this.cursor + i) % points.length;
      const at = projected.points[index];
      if (
        !at ||
        !at.visible ||
        at.x < width * EDGE ||
        at.x > width * (1 - EDGE) ||
        at.y < height * EDGE ||
        at.y > height * (1 - EDGE)
      ) {
        continue;
      }
      this.cursor = (index + 1) % points.length;
      return this.motor.runIdle((signal) => this.motor.moveCursor({ x: at.x, y: at.y }, { cursor: "arrow", targetWidth: 48 }, signal));
    }
    return false;
  }
}
