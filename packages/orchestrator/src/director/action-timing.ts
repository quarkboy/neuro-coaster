import { AsyncLocalStorage } from "node:async_hooks";
import type { NeuroActionCall } from "../neuro/types.ts";

/** Local observability only. Never add timing chatter to model context.
 * Concurrent inspections have their own request even inside a long build. */
export interface ActionTiming {
  id: string;
  name: string;
  received: number;
  acknowledged?: number;
  accepted?: boolean;
  started?: number;
  confirmed?: number;
  reported?: number;
  completed?: number;
  motorIdle?: number;
  prompted?: number;
}

const active = new AsyncLocalStorage<ActionTiming>();

export function markAction(stage: "confirmed" | "reported" | "prompted") {
  const timing = active.getStore();
  if (timing) timing[stage] ??= Date.now();
}

export class ActionTimings {
  private recent: ActionTiming[] = [];

  begin(call: NeuroActionCall) {
    const timing: ActionTiming = { id: call.id, name: call.name, received: Date.now() };
    this.recent.unshift(timing);
    this.recent.length = Math.min(128, this.recent.length);
    return timing;
  }

  run(timing: ActionTiming, execute: () => Promise<void>) {
    timing.started = Date.now();
    return active.run(timing, execute).finally(() => { timing.completed = Date.now(); });
  }

  private awaitingPrompt: ActionTiming[] = [];

  drained() {
    const now = Date.now();
    this.awaitingPrompt = this.recent.filter(t => t.completed !== undefined && t.motorIdle === undefined);
    for (const t of this.awaitingPrompt) t.motorIdle = now;
  }

  prompted() {
    const now = Date.now();
    for (const t of this.awaitingPrompt) t.prompted ??= now;
  }

  snapshot() { return this.recent.map(t => ({ ...t })); }
}
