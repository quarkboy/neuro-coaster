import { isGameSpeed, type GameSpeed } from "@neuro-coaster/protocol";
import type { IpcClient } from "../../bridge/ipc-client.ts";

export class WorkStopped extends Error {}

// A stop releases the serialized writer at a safe boundary. Resuming a
// rebalance computes a fresh delta from the actual painted tiles.
export class ParkWork {
  slow = () => false;
  notify?: (message: string) => void;
  status = "";
  private stopping = false;
  private last = 0;

  stop() {
    if (!this.status) return { ok: false, message: "No interruptible maintenance job is running." };
    this.stopping = true;
    return { ok: true, message: "Stopping after the current gesture or group. Completed edits stay in place." };
  }

  checkpoint = (detail: string) => {
    if (!this.status) return;
    if (this.stopping) throw new WorkStopped("Stopped at " + this.status + " Completed edits retained.");
    this.status = detail;
    if (Date.now() - this.last >= 10000) {
      this.last = Date.now();
      this.notify?.(detail + " Use stop_work to interrupt.");
    }
  };

  async run<T>(client: IpcClient, label: string, body: () => Promise<T>): Promise<T> {
    if (this.status) return body();
    this.status = label;
    this.stopping = false;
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
