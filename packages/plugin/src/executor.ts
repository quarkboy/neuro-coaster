import { guardPathEdit } from "./path-guard.ts";
import { PeepPickupType, type EditActor, type EngineActionCall, type EngineActionResult } from "@neuro-coaster/protocol";
import { freeFootprint, matchesFeature } from "./feature.ts";
import { borderStillClear, matchesWall } from "./wall.ts";
import { matchesDecoration } from "./decoration.ts";
import { finishPendingExecution, pushPendingExecution } from "./multiplayer.ts";

const RESERVED_KEYS = new Set(["error", "errorTitle", "errorMessage", "cost"]);

function toEngineResult(res: GameActionResult): EngineActionResult {
  const data: Record<string, unknown> = {};
  const raw = res as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!RESERVED_KEYS.has(key) && raw[key] !== undefined) {
      data[key] = raw[key];
    }
  }
  const errCode = res.error ?? 0;
  const out: EngineActionResult = {
    ok: errCode === 0,
    error: errCode,
    cost: res.cost ?? 0,
  };
  if (res.errorTitle !== undefined) out.errorTitle = res.errorTitle;
  if (res.errorMessage !== undefined) out.errorMessage = res.errorMessage;
  if (Object.keys(data).length > 0) out.data = data;
  return out;
}

export function sceneryChanged(call: EngineActionCall, agent?: string, executing = true) {
  return (call.action === "largesceneryplace" && !freeFootprint(call)) ||
    (call.expectedFeature && !matchesFeature(call, agent)) ||
    (call.action === "wallplace" && !borderStillClear(call)) ||
    (call.expectedWall && !matchesWall(call, agent)) ||
    (call.expectedDecoration && !matchesDecoration(call, agent, executing));
}

function invokeAction(
  mode: "query" | "execute",
  call: EngineActionCall,
  done: (result: EngineActionResult) => void,
  actor?: EditActor,
): void {
  try {
    const reason = guardPathEdit(call, mode === "execute", actor?.id);
    if (reason) { done({ ok:false, error:1, cost:0, errorMessage:reason }); return; }
  } catch {
    done({ ok:false, error:1, cost:0, errorMessage:"Could not verify the path edit." });
    return;
  }
  if (sceneryChanged(call, actor?.id, mode === "execute")) {
    done({ ok: false, error: 1, cost: 0, errorMessage: "Decoration changed since planning." });
    return;
  }
  // OpenRCT2 throws synchronously if action names or arg shapes are invalid;
  // wrap in try/catch so IPC calls never hang waiting for a callback.
  const token = mode === "execute" && actor ? pushPendingExecution(call.action, actor, call.args.ride) : null;
  try {
    const fn = mode === "query" ? context.queryAction : context.executeAction;
    fn(
      call.action as ActionType,
      call.args as unknown as GameActionArgs,
      (res: GameActionResult) => {
        if (token !== null) finishPendingExecution(token);
        done(toEngineResult(res));
      },
    );
  } catch (err) {
    if (token !== null) finishPendingExecution(token);
    done({
      ok: false,
      error: -1,
      cost: 0,
      exception: err instanceof Error ? err.message : String(err),
    });
  }
}

export function runQueryBatch(
  calls: EngineActionCall[],
  done: (results: EngineActionResult[]) => void,
  actor?: EditActor,
): void {
  const results: EngineActionResult[] = [];
  let idx = 0;

  const step = (): void => {
    if (idx >= calls.length) {
      done(results);
      return;
    }
    invokeAction("query", calls[idx++], (res) => {
      results.push(res);
      step();
    }, actor);
  };

  step();
}

/**
 * Runs the calls in order. Pacing, highlighting and cancellation belong to the
 * orchestrator's stage, which sends one short batch per visible step.
 */
export function runExecuteBatch(
  calls: EngineActionCall[],
  stopOnError: boolean,
  done: (results: EngineActionResult[], completedCount: number) => void,
  actor?: EditActor,
): void {
  const results: EngineActionResult[] = [];
  let idx = 0;
  let completedCount = 0;

  const step = (): void => {
    if (idx >= calls.length) {
      done(results, completedCount);
      return;
    }
    const call = calls[idx++];
    invokeAction(
      "execute",
      call,
      (res) => {
        results.push(res);
        if (res.ok) {
          completedCount++;
          if (call.action === "peeppickup" && call.args.type === PeepPickupType.PLACE) {
            // Staff.cpp and Guest.cpp close the pickup tool after a drop.
            // Direct actions have no tool callback. Leaving the player holding
            // the old reference makes a second pickup of this person cancel
            // instead. A placed peep is no longer in the picked state, so
            // the cancel only releases the reference.
            invokeAction("execute", {
              action: "peeppickup",
              args: { ...call.args, type: PeepPickupType.CANCEL, y: 0, z: 0 },
            }, step, actor);
            return;
          }
        } else if (stopOnError) {
          done(results, completedCount);
          return;
        }
        step();
      },
      actor,
    );
  };

  step();
}
