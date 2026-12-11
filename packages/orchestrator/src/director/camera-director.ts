import { HEAT_CELL_TILES, tileToWorld, type CameraFocusParams } from "@neuro-coaster/protocol";
import type { Stage } from "../stage/stage.ts";
import type { DirectorWorldView } from "../world/world-view.ts";

export interface CameraTarget {
  label: string;
  params: CameraFocusParams;
}

export interface CameraDirectorOptions {
  stage: Stage;
  getWorld: () => DirectorWorldView | null;
  /** Read on every tick, so the setting can change while running. */
  enabled?: () => boolean;
  intervalMs?: number;
  onPan?: (target: CameraTarget) => void;
}

/**
 * Pans across notable park targets (rides with downtime, open rides, the
 * busiest guest area) when nothing scripted is on stage. Whether it may move
 * the camera is the stage's call: it knows about open menus, builds in
 * progress and recent deliberate focuses.
 */
export class CameraDirector {
  private readonly stage: Stage;
  private readonly getWorld: () => DirectorWorldView | null;
  private readonly enabled: () => boolean;
  private readonly intervalMs: number;
  private readonly onPan?: (target: CameraTarget) => void;

  private timer: NodeJS.Timeout | null = null;
  private cursor = 0;

  constructor(options: CameraDirectorOptions) {
    this.stage = options.stage;
    this.getWorld = options.getWorld;
    this.enabled = options.enabled ?? (() => true);
    this.intervalMs = options.intervalMs ?? 12_000;
    this.onPan = options.onPan;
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
  }

  buildTargets(world: DirectorWorldView): CameraTarget[] {
    const targets: CameraTarget[] = [];
    const withStation = world.rides.flatMap((ride) => {
      const st = ride.stations[0];
      return st ? [{ ride, params: { x: st.x, y: st.y, z: st.z } }] : [];
    });

    for (const { ride, params } of withStation) {
      if (ride.downtime > 0) targets.push({ label: `Ride issue: ${ride.name}`, params });
    }
    for (const { ride, params } of withStation) {
      if (ride.status === "open") targets.push({ label: ride.name, params });
    }

    const busiest = world.guests.heatCells[0];
    if (busiest && busiest.count > 0) {
      const centre = (cell: number): number => tileToWorld(cell * HEAT_CELL_TILES + HEAT_CELL_TILES / 2);
      targets.push({
        label: `Busy area (${busiest.count} guests)`,
        params: { x: centre(busiest.cellX), y: centre(busiest.cellY) },
      });
    }

    if (targets.length === 0) {
      const zone = world.analysis.zones[0];
      targets.push(
        zone
          ? { label: zone.name, params: { x: tileToWorld(zone.centerX), y: tileToWorld(zone.centerY) } }
          : {
              label: "Park center",
              params: {
                x: Math.floor(tileToWorld(world.snapshot.mapSize.x) / 2),
                y: Math.floor(tileToWorld(world.snapshot.mapSize.y) / 2),
              },
            },
      );
    }
    return targets;
  }

  /** Pans to the next target if allowed; returns it, or null when nothing moved. */
  async tick(): Promise<CameraTarget | null> {
    if (!this.enabled() || !this.stage.canAutoPan()) return null;
    const world = this.getWorld();
    if (!world) return null;

    const targets = this.buildTargets(world);
    const chosen = targets[this.cursor % targets.length];
    this.cursor = (this.cursor + 1) % targets.length;
    if (!chosen) return null;

    await this.stage.focus(chosen.params, "auto");
    this.onPan?.(chosen);
    return chosen;
  }
}
