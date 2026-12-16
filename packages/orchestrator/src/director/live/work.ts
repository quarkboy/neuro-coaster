import { isGameSpeed, type GameSpeed } from "@neuro-coaster/protocol";
import type { IpcClient } from "../../bridge/ipc-client.ts";

export const WORK_PROGRESS = "Work: ";

type WorkPurpose = "general" | "cleaningPatrol";

export class WorkStopped extends Error {}
export class WorkYielded extends WorkStopped {}

// A stop releases the serialized writer at a safe boundary. Resuming a
// rebalance computes a fresh delta from the actual painted tiles.
export class ParkWork {
  slow = () => false;
  deferPatrols?: () => void;
  /** Only optional jobs are automatically resumed from fresh game state. */
  yieldRequested?: () => boolean;
  notify?: (message: string) => void;
  status = "";
  private stopping = false;
  private purpose: WorkPurpose = "general";
  private last = 0;
  private hinted = false;

  private progress() {
    const hint = this.hinted ? "" : " Use stop_work to interrupt.";
    this.hinted = true;
    this.last = Date.now();
    this.notify?.(WORK_PROGRESS + this.status + hint);
  }

  onReconnect() {
    if (!this.status || this.stopping) return;
    this.hinted = false;
    this.progress();
  }

  // A renewed litter or rating alert must not cancel the response to it.
  // Explicit stops, shutdown and urgent staff requests still use stop().
  stopForAlert(): boolean {
    if (!this.status || this.purpose === "cleaningPatrol" || this.stopping) return false;
    return this.stop().ok;
  }

  stop() {
    if (!this.status) return { ok: false, message: "No interruptible maintenance job is running." };
    this.stopping = true;
    return { ok: true, message: "Stopping after the current gesture or group. Completed edits stay in place." };
  }

  checkpoint = (detail: string) => {
    if (!this.status) return;
    if (this.stopping) throw new WorkStopped("Stopped at " + this.status + " Completed edits retained.");
    if (this.yieldRequested?.()) throw new WorkYielded();
    this.status = detail;
    if (!this.yieldRequested && Date.now() - this.last >= 10000) {
      this.progress();
    }
  };

  async run<T>(
    client: IpcClient, label: string, body: () => Promise<T>,
    purpose: WorkPurpose = "general",
  ): Promise<T> {
    if (this.status) return body();
    this.status = label;
    this.purpose = purpose;
    this.stopping = false;
    this.hinted = false;
    this.last = Date.now() - 7000;
    let restore: GameSpeed | undefined;
    try {
      if (this.slow()) {
        const { gameSpeed, paused } = await client.getSnapshot();
        if (!paused && isGameSpeed(gameSpeed) && gameSpeed > 1) {
          const result = await client.executeBatch([{ action: "gamesetspeed", args: { speed: 1 } }], true);
          if (result.results[0]?.ok) restore = gameSpeed;
        }
      }
      return await body();
    } finally {
      this.status = "";
      this.purpose = "general";
      if (restore) {
        try {
          if ((await client.getSnapshot()).gameSpeed === 1) {
            const result = await client.executeBatch([{ action: "gamesetspeed", args: { speed: restore } }], true);
            if (!result.results[0]?.ok) throw new Error("Speed rejected");
          }
        } catch { this.notify?.("Could not restore simulation speed. Check the clock."); }
      }
    }
  }
}
