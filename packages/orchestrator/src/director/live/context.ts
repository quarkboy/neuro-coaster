import type { EngineActionCall, ExecuteBatchResult } from "@neuro-coaster/protocol";
import type { IpcClient } from "../../bridge/ipc-client.ts";
import type { Stage } from "../../stage/stage.ts";
import type { WorldModel } from "../../world/world-model.ts";
import type { EngineCatalog } from "./catalog.ts";

/**
 * What every part of the live engine works with. `LiveDirectorEngine` builds
 * one and hands it to the functions in this folder; none of them keeps state
 * of its own except through here.
 */
export interface LiveContext {
  readonly client: IpcClient;
  readonly world: WorldModel;
  readonly stage: Stage;
  readonly catalog: EngineCatalog;
  readonly scenes: SceneRunner;
  /** Staff IDs pinned by the AI to an explicit `zone_id`, excluded from automatic rebalancing. */
  readonly pinnedStaffIds: Set<number>;
  /** Optional multi-agent identity for reservation & attribution filtering. */
  readonly agentId?: string;
  readonly agentName?: string;
}

/**
 * Runs actions in view of the audience and tidies up afterwards.
 *
 * A *scene* is one thing done from Neuro's point of view (a ride update, a
 * hire, a landscaping job). The stage is held for its duration, and whatever
 * it left on screen (open windows) is put away when the outermost scene ends.
 */
export class SceneRunner {
  private readonly client: IpcClient;
  private readonly stage: Stage;
  /** Scenes in progress; the stage is tidied when the outermost one ends. */
  private depth = 0;

  constructor(client: IpcClient, stage: Stage) {
    this.client = client;
    this.stage = stage;
  }

  /** Holds the stage for `body` and settles it afterwards. Scenes may nest. */
  async scene<T>(reason: string, body: () => Promise<T>): Promise<T> {
    const release = this.stage.hold(reason);
    this.depth += 1;
    try {
      return await body();
    } finally {
      this.depth -= 1;
      if (this.depth === 0) await this.stage.settle?.().catch(() => {});
      release();
    }
  }

  /**
   * Runs management actions. A stage that can show them being done (the
   * motor, through the game's own windows) gets them; otherwise they go
   * straight to the game. The results look the same either way.
   */
  act(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    // Outside a scene nobody would close the windows this leaves open, so it becomes one.
    if (this.depth === 0) return this.scene("management", () => this.act(calls, stopOnError));
    return this.stage.performActions
      ? this.stage.performActions(calls, stopOnError)
      : this.client.executeBatch(calls, stopOnError);
  }
}
