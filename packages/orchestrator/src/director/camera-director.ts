import type { CameraFocusParams } from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "./presenter.ts";

export interface CameraTarget {
  label: string;
  params: CameraFocusParams;
}

export interface CameraDirectorOptions {
  enabled?: boolean;
  intervalMs?: number;
  manualCooldownMs?: number;
  getWorld: () => DirectorWorldView | null;
  focus: (target: CameraFocusParams) => Promise<void>;
  canPan?: () => boolean;
  onPan?: (target: CameraTarget) => void;
  now?: () => number;
}

/**
 * Periodically pans the viewport across notable park targets (downtime/broken rides,
 * open rides, busy guest heat cells, and park center) while yielding to manual focus.
 */
export class CameraDirector {
  private enabled: boolean;
  private readonly intervalMs: number;
  private readonly manualCooldownMs: number;
  private readonly getWorld: () => DirectorWorldView | null;
  private readonly focus: (target: CameraFocusParams) => Promise<void>;
  private readonly canPan?: () => boolean;
  private readonly onPan?: (target: CameraTarget) => void;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  private lastManualFocusAt = -Infinity;
  private cursor = 0;

  constructor(options: CameraDirectorOptions) {
    this.enabled = options.enabled ?? true;
    this.intervalMs = options.intervalMs ?? 12_000;
    this.manualCooldownMs = options.manualCooldownMs ?? 15_000;
    this.getWorld = options.getWorld;
    this.focus = options.focus;
    this.canPan = options.canPan;
    this.onPan = options.onPan;
    this.now = options.now ?? (() => Date.now());
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  noteManualFocus(): void {
    this.lastManualFocusAt = this.now();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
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

    // Priority 1: rides experiencing downtime or not yet open
    for (const r of world.rides) {
      const st = r.stations[0];
      if (!st) continue;
      if (r.downtime > 0) {
        targets.push({
          label: `Ride issue: ${r.name}`,
          params: { x: st.x, y: st.y, z: st.z },
        });
      }
    }

    // Priority 2: open rides
    for (const r of world.rides) {
      const st = r.stations[0];
      if (!st) continue;
      if (r.status === "open") {
        targets.push({
          label: r.name,
          params: { x: st.x, y: st.y, z: st.z },
        });
      }
    }

    // Priority 3: busiest guest cluster
    const topCell = world.guests.heatCells[0];
    if (topCell && topCell.count > 0) {
      targets.push({
        label: `Busy area (${topCell.count} guests)`,
        params: {
          x: (topCell.cellX * 8 + 4) * 32,
          y: (topCell.cellY * 8 + 4) * 32,
        },
      });
    }

    // Fallback: main park zone or map center
    if (targets.length === 0) {
      const zone = world.analysis.zones[0];
      targets.push(
        zone
          ? {
              label: zone.name,
              params: { x: zone.centerX * 32, y: zone.centerY * 32 },
            }
          : {
              label: "Park center",
              params: {
                x: Math.floor((world.snapshot.mapSize.x * 32) / 2),
                y: Math.floor((world.snapshot.mapSize.y * 32) / 2),
              },
            },
      );
    }

    return targets;
  }

  async tick(): Promise<CameraTarget | null> {
    if (!this.enabled) return null;
    if (this.canPan && !this.canPan()) {
      return null;
    }
    if (this.now() - this.lastManualFocusAt < this.manualCooldownMs) {
      return null;
    }
    const world = this.getWorld();
    if (!world) return null;

    const targets = this.buildTargets(world);
    const chosen = targets[this.cursor % targets.length];
    this.cursor = (this.cursor + 1) % targets.length;
    if (!chosen) return null;

    await this.focus(chosen.params);
    this.onPan?.(chosen);
    return chosen;
  }
}
