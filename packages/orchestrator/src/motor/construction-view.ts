import { decodeMapTiles, worldToTile, type EngineActionCall } from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { MotorEngine } from "./engine.ts";
import type { WorldSight } from "./world-sight.ts";

/** A build owns only the underground bit, never the other toolbar preferences.
 * Native ghosts may switch this bit themselves, so read it before each change. */
export class ConstructionView {
  private original?: boolean;
  private target?: boolean;

  private readonly engine: MotorEngine;
  private readonly sight: WorldSight;
  private readonly client: IpcClient;

  constructor(engine: MotorEngine, sight: WorldSight, client: IpcClient) {
    this.engine = engine;
    this.sight = sight;
    this.client = client;
  }

  async begin(): Promise<void> {
    this.original = (await this.engine.uiState())?.seeThrough.underground;
  }

  async follow(call: EngineActionCall, signal: AbortSignal): Promise<void> {
    if (this.original === undefined) return;
    this.target = this.original;
    const { x, y, z } = call.args;
    if (
      ["trackplace", "trackremove", "footpathplace"].includes(call.action) &&
      typeof x === "number" &&
      typeof y === "number" &&
      typeof z === "number" &&
      this.client.getMapTiles
    ) {
      const map = await this.client
        .getMapTiles({ x0: worldToTile(x), y0: worldToTile(y), width: 1, height: 1 })
        .catch(() => null);
      const tile = map && decodeMapTiles(map)[0];
      if (tile) this.target = z < tile.surfaceZ;
    }
    await this.ensure(signal);
  }

  async ensure(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.target === undefined) return;
    // A released pointer can only show a simulated click. Never use it
    // for a real menu choice after the windows handed a step back.
    const changed =
      this.engine.captured &&
      (await this.sight.setSeeThrough("underground", this.target, signal).catch(() => false));
    signal.throwIfAborted();
    if (!changed) await this.engine.resetConstructionView(this.target);
  }

  async restore(closePreview?: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const original = this.original;
    if (original === undefined) return;
    this.original = this.target = undefined;
    try {
      await this.engine.run(async (signal) => {
        const state = await this.engine.uiState();
        // Closing a construction window later also clears underground mode.
        if (state?.seeThrough.underground === original && !(original && state.construction && closePreview))
          return;
        // A live track ghost can reassert its own level every frame, even
        // after a toolbar click. Put away just that preview before restoring.
        if (state?.construction && closePreview) {
          await closePreview(signal);
          if ((await this.engine.uiState())?.seeThrough.underground === original) return;
        }
        if (
          this.engine.animating &&
          this.engine.captured &&
          (await this.sight.setSeeThrough("underground", original, signal))
        )
          return;
        await this.engine.resetConstructionView(original);
      });
    } catch {
      await this.engine.resetConstructionView(original).catch(() => {});
    }
  }
}
