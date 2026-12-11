import { isGameSpeed, type GameSpeed } from "@neuro-coaster/protocol";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { ActionExecutionFeedback, PlacementMenu } from "../director/engine.ts";
import type { ActivityEntry, ParkDirector } from "../director/park-director.ts";
import { formatDate, formatDollars } from "../director/presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { NeuroClient } from "../neuro/client.ts";
import { parseMotorSpeed, type SessionSettings, type SettingsStore } from "../settings.ts";

/** What the on-screen cursor is doing, for the console's indicator. */
export interface MotorStatus {
  /**
   * `off`: this game has no cursor (see `reason`). `instant`: it has, but the speed is 0, so
   * everything is applied at once. `working`: a build or a window is being operated.
   * `ready`: waiting, possibly drifting.
   */
  state: "off" | "instant" | "working" | "ready";
  /** Why it is off: `headless`, `unpatched`, or an unsupported version. */
  reason?: string;
  /** `neuroMotor` API version of the running game. */
  version?: number;
  /** False on an older patched build that can build through windows but not manage through them. */
  management?: boolean;
}

export interface ConsoleStateSnapshot {
  neuroConnected: boolean;
  motor: MotorStatus;
  mode: string;
  settings: SessionSettings;
  park: {
    name: string;
    open: boolean;
    date: string;
    cashFormatted: string;
    loanFormatted: string;
    guests: number;
    rating: number;
    weather: string;
    paused: boolean;
    gameSpeed: number;
    scenarioStatus: string;
  } | null;
  rides: Array<{
    id: number;
    name: string;
    classification: string;
    status: string;
    customers: number;
    profitFormatted: string;
  }>;
  activeMenu: {
    menuId: number;
    itemName: string;
    proposals: Array<{ choice: number; summary: string }>;
  } | null;
  activeCoasterDraft: Pick<
    CoasterBuilderView,
    | "stepId"
    | "rideId"
    | "rideName"
    | "rideTypeName"
    | "sectionCount"
    | "isClosed"
    | "headSpeedMph"
    | "headHeightFt"
    | "sim"
    | "diagnostics"
    | "fixes"
    | "options"
  > | null;
  activeCrisis: {
    eventId: number;
    summary: string;
    options: Array<{ choice: number; label: string }>;
  } | null;
  activity: ActivityEntry[];
}

export type OverrideCommand =
  | { type: "cancel_build" }
  | { type: "scrap_coaster" }
  | { type: "choose_site"; choice: number }
  | { type: "focus_ride"; rideId: number }
  | { type: "toggle_ride_status"; rideId: number; status: "open" | "close" }
  | { type: "hire_handyman" }
  | { type: "hire_mechanic" }
  | { type: "open_park" }
  | { type: "toggle_pause" };

export interface SessionControllerOptions {
  director: ParkDirector;
  settings: SettingsStore;
  neuro: NeuroClient;
  /** Left out by sessions with no motor at all (tests); the console then shows it as off. */
  getMotorStatus?: () => MotorStatus;
}

/** How often the motor is looked at for a change of state worth pushing to the console. */
const MOTOR_WATCH_MS = 300;

/**
 * The operator's view of a session, behind the web console: a state snapshot
 * to render, settings to change, and overrides to run. Overrides go through
 * the director so they take their turn with Neuro's actions.
 */
export class SessionController {
  private readonly director: ParkDirector;
  private readonly settings: SettingsStore;
  private readonly neuro: NeuroClient;
  private listeners = new Set<(state: ConsoleStateSnapshot) => void>();
  private subscriptions: Array<() => void>;
  private readonly getMotorStatus: () => MotorStatus;
  private motorWatch: NodeJS.Timeout | null = null;
  private lastMotorState = "";

  constructor(options: SessionControllerOptions) {
    this.director = options.director;
    this.settings = options.settings;
    this.neuro = options.neuro;
    this.getMotorStatus = options.getMotorStatus ?? (() => ({ state: "off", reason: "headless" }));
    this.subscriptions = [this.director.onActivity(() => this.broadcastState())];
  }

  dispose(): void {
    this.watchMotor(false);
    for (const unsubscribe of this.subscriptions.splice(0)) {
      unsubscribe();
    }
    this.listeners.clear();
  }

  onStateChange(listener: (state: ConsoleStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    this.watchMotor(true);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.watchMotor(false);
    };
  }

  /** The motor starts and stops work many times between two state refreshes; push those changes as they happen. */
  private watchMotor(on: boolean): void {
    if (!on) {
      if (this.motorWatch) clearInterval(this.motorWatch);
      this.motorWatch = null;
      return;
    }
    if (this.motorWatch) return;
    this.lastMotorState = this.getMotorStatus().state;
    this.motorWatch = setInterval(() => {
      const state = this.getMotorStatus().state;
      if (state === this.lastMotorState) return;
      this.lastMotorState = state;
      this.broadcastState();
    }, MOTOR_WATCH_MS);
    this.motorWatch.unref();
  }

  broadcastState(): void {
    if (this.listeners.size === 0) return;
    const snap = this.getStateSnapshot();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  getStateSnapshot(): ConsoleStateSnapshot {
    const world: DirectorWorldView | null = this.director.getWorldView();
    const menu: PlacementMenu | null = this.director.getActiveMenu();
    const coasterDraft = this.director.getActiveCoasterDraft();
    const crisis = this.director.getActiveCrisis();
    const settings = this.settings.get();
    // The game is the authority on its speed (it can be changed from the GUI too).
    const liveSpeed = world?.snapshot.gameSpeed;
    const gameSpeed: GameSpeed = isGameSpeed(liveSpeed) ? liveSpeed : settings.gameSpeed;

    return {
      neuroConnected: this.neuro.isConnected(),
      motor: this.getMotorStatus(),
      mode: this.director.getMode(),
      settings: { ...settings, gameSpeed },
      park: world
        ? {
            name: world.snapshot.parkName,
            open: world.snapshot.parkOpen,
            date: formatDate(world.snapshot.date),
            cashFormatted: formatDollars(world.snapshot.cash),
            loanFormatted: formatDollars(world.snapshot.bankLoan),
            guests: world.snapshot.guests,
            rating: world.snapshot.rating,
            weather: world.snapshot.weather.current,
            paused: world.snapshot.paused,
            gameSpeed,
            scenarioStatus: world.snapshot.scenario.status,
          }
        : null,
      rides: world
        ? world.rides.map((r) => ({
            id: r.id,
            name: r.name,
            classification: r.classification,
            status: r.status,
            customers: r.totalCustomers,
            profitFormatted: formatDollars(r.totalProfit),
          }))
        : [],
      activeMenu: menu
        ? {
            menuId: menu.menuId,
            itemName: menu.itemName,
            proposals: menu.proposals.map((p) => ({ choice: p.choice, summary: p.summary })),
          }
        : null,
      activeCoasterDraft: coasterDraft
        ? {
            stepId: coasterDraft.stepId,
            rideId: coasterDraft.rideId,
            rideName: coasterDraft.rideName,
            rideTypeName: coasterDraft.rideTypeName,
            sectionCount: coasterDraft.sectionCount,
            isClosed: coasterDraft.isClosed,
            headSpeedMph: coasterDraft.headSpeedMph,
            headHeightFt: coasterDraft.headHeightFt,
            sim: coasterDraft.sim,
            diagnostics: coasterDraft.diagnostics,
            fixes: coasterDraft.fixes,
            options: coasterDraft.options,
          }
        : null,
      activeCrisis: crisis
        ? { eventId: crisis.eventId, summary: crisis.summary, options: crisis.options }
        : null,
      activity: this.director.getRecentActivity(40),
    };
  }

  /** Applies the well-formed fields of an untrusted patch (it arrives over HTTP). */
  async updateSettings(patch: Partial<Record<keyof SessionSettings, unknown>>): Promise<ConsoleStateSnapshot> {
    const clean: Partial<SessionSettings> = {};
    for (const key of ["chaosEnabled", "autoCamera", "hudVisible", "autoPauseOnModal"] as const) {
      const value = patch[key];
      if (typeof value === "boolean") clean[key] = value;
    }
    if (isGameSpeed(patch.gameSpeed)) clean.gameSpeed = patch.gameSpeed;
    const motorSpeed = parseMotorSpeed(patch.motorSpeed);
    if (motorSpeed !== undefined) clean.motorSpeed = motorSpeed;

    await this.settings.update(clean);
    this.broadcastState();
    return this.getStateSnapshot();
  }

  sendNudge(message: string): { ok: boolean } {
    const trimmed = message.trim();
    if (!trimmed) return { ok: false };
    this.director.nudge(trimmed);
    this.broadcastState();
    return { ok: true };
  }

  async runOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback> {
    const result = await this.dispatchOverride(cmd);
    this.broadcastState();
    return result;
  }

  private dispatchOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback> {
    const { director } = this;
    switch (cmd.type) {
      case "cancel_build":
        return director.forceCancelPlacement();
      case "scrap_coaster":
        return director.forceScrapCoaster();
      case "choose_site":
        return director.forceChooseSite(cmd.choice);
      case "focus_ride":
        return director.runOperatorAction("Focus ride", (engine, world) =>
          engine.focusCamera({ targetType: "ride", targetId: cmd.rideId, world }),
        );
      case "toggle_ride_status":
        return director.runOperatorAction("Ride status", (engine) =>
          engine.updateRide({ rideId: cmd.rideId, status: cmd.status }),
        );
      case "hire_handyman":
      case "hire_mechanic":
        return director.runOperatorAction("Hire staff", (engine) => engine.manageStaff({ action: cmd.type }));
      case "open_park":
        return director.runOperatorAction("Open park", (engine) => engine.setParkOpen(true));
      case "toggle_pause":
        return director.runOperatorAction("Pause", (engine, world) => engine.setPaused(!world.snapshot.paused));
      default:
        return Promise.resolve({ ok: false, message: "Unknown override command." });
    }
  }
}
