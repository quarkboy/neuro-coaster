import {
  formatDate,
  formatDollars,
  type DirectorWorldView,
} from "../director/presenter.ts";
import type { CameraDirector } from "../director/camera-director.ts";
import type {
  ActionExecutionFeedback,
  ActivityEntry,
  DirectorEngine,
  ParkDirector,
  PlacementMenu,
} from "../director/state-machine.ts";
import type { NeuroClient } from "../neuro/client.ts";

export interface StreamSettings {
  chaosEnabled: boolean;
  autoCamera: boolean;
  hudVisible: boolean;
  autoPauseOnModal: boolean;
  gameSpeed: 1 | 2 | 3 | 4;
}

export interface ConsoleStateSnapshot {
  neuroConnected: boolean;
  mode: string;
  settings: StreamSettings;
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
  activeCrisis: {
    eventId: number;
    summary: string;
    options: Array<{ choice: number; label: string }>;
  } | null;
  activity: ActivityEntry[];
}

export type OverrideCommand =
  | { type: "cancel_build" }
  | { type: "choose_site"; choice: number }
  | { type: "focus_ride"; rideId: number }
  | { type: "toggle_ride_status"; rideId: number; status: "open" | "close" }
  | { type: "hire_handyman" }
  | { type: "hire_mechanic" }
  | { type: "open_park" }
  | { type: "toggle_pause" };

export interface SessionControllerOptions {
  director: ParkDirector;
  camera: CameraDirector;
  engine: DirectorEngine;
  neuro: NeuroClient;
  initialSpeed?: 1 | 2 | 3 | 4;
}

export class SessionController {
  private readonly director: ParkDirector;
  private readonly camera: CameraDirector;
  private readonly engine: DirectorEngine;
  private readonly neuro: NeuroClient;
  private gameSpeed: 1 | 2 | 3 | 4;
  private listeners = new Set<(state: ConsoleStateSnapshot) => void>();
  private unsubscribeActivity: (() => void) | null = null;

  constructor(options: SessionControllerOptions) {
    this.director = options.director;
    this.camera = options.camera;
    this.engine = options.engine;
    this.neuro = options.neuro;
    this.gameSpeed = options.initialSpeed ?? 1;

    this.unsubscribeActivity = this.director.onActivity(() => {
      this.broadcastState();
    });
  }

  dispose(): void {
    if (this.unsubscribeActivity) {
      this.unsubscribeActivity();
      this.unsubscribeActivity = null;
    }
    this.listeners.clear();
  }

  onStateChange(listener: (state: ConsoleStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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
    const crisis = this.director.getActiveCrisis();

    const snapSpeed = world?.snapshot.gameSpeed;
    const effectiveSpeed =
      snapSpeed === 1 || snapSpeed === 2 || snapSpeed === 3 || snapSpeed === 4
        ? snapSpeed
        : this.gameSpeed;

    return {
      neuroConnected: this.neuro.isConnected(),
      mode: this.director.getMode(),
      settings: {
        chaosEnabled: this.director.getChaosEnabled(),
        autoCamera: this.camera.isEnabled(),
        hudVisible: this.director.getHudVisible(),
        autoPauseOnModal: this.director.getAutoPauseOnModal(),
        gameSpeed: effectiveSpeed,
      },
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
            gameSpeed: effectiveSpeed,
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
            proposals: menu.proposals.map((p) => ({
              choice: p.choice,
              summary: p.summary,
            })),
          }
        : null,
      activeCrisis: crisis
        ? {
            eventId: crisis.eventId,
            summary: crisis.summary,
            options: crisis.options,
          }
        : null,
      activity: this.director.getRecentActivity(40),
    };
  }

  async updateSettings(patch: Partial<StreamSettings>): Promise<ConsoleStateSnapshot> {
    if (typeof patch.chaosEnabled === "boolean") {
      await this.director.setChaosEnabled(patch.chaosEnabled);
    }
    if (typeof patch.autoCamera === "boolean") {
      this.camera.setEnabled(patch.autoCamera);
    }
    if (typeof patch.hudVisible === "boolean") {
      await this.director.setHudVisible(patch.hudVisible);
    }
    if (typeof patch.autoPauseOnModal === "boolean") {
      this.director.setAutoPauseOnModal(patch.autoPauseOnModal);
    }
    if (
      patch.gameSpeed === 1 ||
      patch.gameSpeed === 2 ||
      patch.gameSpeed === 3 ||
      patch.gameSpeed === 4
    ) {
      this.gameSpeed = patch.gameSpeed;
      await this.engine.setGameSpeed(patch.gameSpeed);
      await this.director.refreshWorldSafe();
    }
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
    let result: ActionExecutionFeedback;
    switch (cmd.type) {
      case "cancel_build":
        result = await this.director.forceCancelPlacement();
        break;
      case "choose_site":
        result = await this.director.forceChooseSite(cmd.choice);
        break;
      case "focus_ride": {
        const world = this.director.getWorldView() ?? (await this.director.refreshWorldSafe());
        this.camera.noteManualFocus();
        result = await this.engine.focusCamera({
          targetType: "ride",
          targetId: cmd.rideId,
          world,
        });
        break;
      }
      case "toggle_ride_status":
        result = await this.engine.updateRide({ rideId: cmd.rideId, status: cmd.status });
        await this.director.refreshWorldSafe();
        break;
      case "hire_handyman":
        result = await this.engine.manageStaff({ action: "hire_handyman" });
        await this.director.refreshWorldSafe();
        break;
      case "hire_mechanic":
        result = await this.engine.manageStaff({ action: "hire_mechanic" });
        await this.director.refreshWorldSafe();
        break;
      case "open_park":
        result = this.engine.setParkOpen
          ? await this.engine.setParkOpen(true)
          : { ok: false, message: "Park open control unsupported by engine." };
        await this.director.refreshWorldSafe();
        break;
      case "toggle_pause": {
        const world = this.director.getWorldView() ?? (await this.director.refreshWorldSafe());
        result = await this.engine.setPaused(!world.snapshot.paused);
        await this.director.refreshWorldSafe();
        break;
      }
      default:
        result = { ok: false, message: "Unknown override command." };
    }
    this.broadcastState();
    return result;
  }
}
