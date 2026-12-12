import type { EngineActionResult, ExecuteBatchResult } from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import type { Stage } from "./stage.ts";

/**
 * Runs ready-to-execute steps (their calls need no ride filled in) so the
 * audience sees each one: the stage presents a step, then it executes. An
 * instant stage gets them as one batch. Same contract as `execute_batch`.
 *
 * This is for edits made outside a `BuildPlan`: coaster draft pieces and
 * landscaping. Whole builds go through `executeBuildPlan`.
 */
export async function executeStagedSteps(
  client: IpcClient,
  stage: Stage,
  steps: readonly BuildStep[],
  stopOnError: boolean,
  signal?: AbortSignal,
  checkpoint?: (index: number) => void,
): Promise<ExecuteBatchResult> {
  if (steps.length === 0) return { results: [], completedCount: 0 };
  if (stage.instant) {
    checkpoint?.(0);
    return client.executeBatch(
      steps.map((s) => s.call),
      stopOnError,
    );
  }
  if (stage.performAreaSteps) {
    return stage.performAreaSteps(steps, stopOnError, signal, checkpoint);
  }
  const results: EngineActionResult[] = [];
  let completedCount = 0;
  try {
    for (let i = 0; i < steps.length; i++) {
      checkpoint?.(i);
      const step = steps[i]!;
      await stage.presentBuildStep(step, { index: i, total: steps.length, signal });
      const res = (await client.executeBatch([step.call], true)).results[0] ?? { ok: false, error: 1, cost: 0 };
      results.push(res);
      if (res.ok) {
        completedCount++;
      } else if (stopOnError) {
        break;
      }
    }
  } finally {
    await stage.setHighlight([]).catch(() => {});
  }
  return { results, completedCount };
}
