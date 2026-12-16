import type { GameSpeed } from "@neuro-coaster/protocol";
import { MOTOR_SPEED_MAX } from "./config.ts";

export { MOTOR_SPEED_MAX };

/** Operator-adjustable session settings (CLI flags at start, web console live). */
export interface SessionSettings {
  /** Registers the optional chaos `guest_action`. */
  chaosEnabled: boolean;
  /** Lets the auto-director pan the camera when nothing scripted is happening. */
  autoCamera: boolean;
  /** Shows the in-window retro HUD. */
  hudVisible: boolean;
  /** Pauses the simulation while a placement menu is open. */
  autoPauseOnModal: boolean;
  slowMaintenance: boolean;
  allowParkOpening: boolean;
  coasterMode: "engineering" | "assisted";
  /** Requested simulation speed. */
  gameSpeed: GameSpeed;
  /**
   * Pace of the on-screen cursor and camera: 1 is human speed, 2 twice as
   * fast, 0 skips the motion entirely (builds appear at once).
   */
  motorSpeed: number;
}


/** A well-formed `motorSpeed`, or undefined for anything else. */
export function parseMotorSpeed(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MOTOR_SPEED_MAX
    ? value
    : undefined;
}

export const DEFAULT_SETTINGS: SessionSettings = {
  chaosEnabled: false,
  autoCamera: true,
  hudVisible: true,
  autoPauseOnModal: false,
  slowMaintenance: false,
  allowParkOpening: true,
  coasterMode: "engineering",
  gameSpeed: 1,
  motorSpeed: 1,
};

export type SettingsListener = (
  next: Readonly<SessionSettings>,
  changed: ReadonlySet<keyof SessionSettings>,
  source: "settings" | "speed_override",
) => void | Promise<void>;

/**
 * The one place session settings live. Components read `get()` when they need
 * a value and `subscribe()` when they must react to a change; nothing keeps
 * its own copy. A new setting is one field here.
 */
export class SettingsStore {
  private current: SessionSettings;
  private listeners = new Set<SettingsListener>();

  constructor(initial: Partial<SessionSettings> = {}) {
    this.current = { ...DEFAULT_SETTINGS, ...initial };
  }

  get(): Readonly<SessionSettings> {
    return this.current;
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Applies the fields of `patch` that differ and resolves once every listener
   * has finished reacting. Returns the set of fields that changed.
   */
  async update(patch: Partial<SessionSettings>, source: "settings" | "speed_override" = "settings"): Promise<ReadonlySet<keyof SessionSettings>> {
    const changed = new Set<keyof SessionSettings>();
    const next = { ...this.current };
    for (const key of Object.keys(patch) as Array<keyof SessionSettings>) {
      const value = patch[key];
      if (value !== undefined && key in this.current && this.current[key] !== value) {
        (next as Record<string, unknown>)[key] = value;
        changed.add(key);
      }
    }
    if (changed.size === 0) return changed;
    this.current = next;
    await Promise.all([...this.listeners].map((l) => l(next, changed, source)));
    return changed;
  }
}
