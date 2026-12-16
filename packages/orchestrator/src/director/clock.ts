import type { DirectorEngine, ActionExecutionFeedback } from "./engine.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { SettingsStore } from "../settings.ts";
import { isGameSpeed, type GameSpeed, type ParkSnapshot } from "@neuro-coaster/protocol";

// The toolbar labels are multipliers. OpenRCT2 accepts the one-based menu index.
export const GAME_MULTIPLIERS = [1, 2, 4, 8] as const;

export function speedLevel(multiplier: number): GameSpeed | undefined {
  const level = GAME_MULTIPLIERS.findIndex(n => n === multiplier) + 1;
  return isGameSpeed(level) ? level : undefined;
}

export function clockLabel({ paused, gameSpeed }: Pick<ParkSnapshot, "paused" | "gameSpeed">) {
  const pace = isGameSpeed(gameSpeed) ? GAME_MULTIPLIERS[gameSpeed - 1] + "×" : "unknown speed";
  return paused ? "Paused (" + pace + ")" : pace;
}

// The park stops producing day events while paused. Use the existing periodic
// snapshot instead. Only a delivered reminder advances the backoff.
export class PauseReminders {
  private next?: number;
  private interval = 30000;

  observe(pausedInPark: boolean, canPrompt: boolean, now = Date.now()): boolean {
    if (!pausedInPark) {
      this.next = undefined;
      this.interval = 30000;
      return false;
    }
    this.next ??= now + this.interval;
    if (!canPrompt || now < this.next) return false;
    this.interval = Math.min(600000, this.interval * 2);
    this.next = now + this.interval;
    return true;
  }
}

/** SDK clock changes are serialized with other writers. Manual pauses belong
 * to the operator even if the simulation was already stopped. */
export class AgentClock {
  readonly reminders = new PauseReminders();
  private agentPaused = false;
  private readonly engine: DirectorEngine;
  private readonly refresh: () => Promise<DirectorWorldView>;
  private readonly settings: SettingsStore;

  constructor(engine: DirectorEngine, refresh: () => Promise<DirectorWorldView>, settings: SettingsStore) {
    this.engine = engine;
    this.refresh = refresh;
    this.settings = settings;
  }

  relinquish() { this.agentPaused = false; }

  async resumeForBuild() {
    if (!this.agentPaused) return;
    const result = await this.engine.setPaused(false);
    if (!result.ok) throw new Error(result.message);
    this.relinquish();
  }

  async setSpeed(speed: GameSpeed | 0): Promise<ActionExecutionFeedback> {
    const before = (await this.refresh()).snapshot;
    if (before.paused && !this.agentPaused) {
      return { ok: false, message: "Game paused externally. Waiting for operator resume." };
    }
    if (speed && before.gameSpeed !== speed) {
      const result = await this.engine.setGameSpeed(speed);
      if (!result.ok) return result;
    }
    if (before.paused !== (speed === 0)) {
      const result = await this.engine.setPaused(speed === 0);
      if (!result.ok) return result;
      this.agentPaused = speed === 0 && result.changed;
    }
    const actual = (await this.refresh()).snapshot;
    const ok = speed ? !actual.paused && actual.gameSpeed === speed : actual.paused;
    if (ok && speed) await this.settings.update({ gameSpeed: speed }, "speed_override");
    return { ok, message: (ok ? "Game speed: " : "Clock change failed. Current state: ") + clockLabel(actual) + "." };
  }

  observe(snapshot: ParkSnapshot, inPark: boolean, canPrompt: boolean) {
    if (!snapshot.paused) this.relinquish();
    const paused = snapshot.paused && inPark && snapshot.scenario.status === "inProgress";
    if (!this.reminders.observe(paused, canPrompt)) return;
    const message = this.agentPaused
      ? "Still paused. To resume use set_game_speed with multiplier 1, 2, 4 or 8."
      : "Game paused externally. Waiting for the operator to resume.";
    return { message, silent: !this.agentPaused };
  }
}
