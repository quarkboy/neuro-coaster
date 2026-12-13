import { describeEngineError, type EngineActionCall, type EngineActionResult } from "@neuro-coaster/protocol";
import type { DecoratePlan } from "../../solver/scenery.ts";
import { landscapeMessages } from "../messages.ts";
import type { LiveContext } from "./context.ts";

/** Replan after dry runs so invalid sites and unaffordable picks don't crowd out alternatives. */
export async function validateDecorations(
  client: Pick<LiveContext["client"], "queryBatch">,
  budget: number,
  propose: (accept: (call: EngineActionCall, base?: EngineActionCall) => boolean) => DecoratePlan,
): Promise<DecoratePlan> {
  const checked = new Map<string, EngineActionResult>();
  const key = (call: EngineActionCall) => JSON.stringify(call);
  // Bound IPC on heavily obstructed maps. The last pass uses only confirmed placements.
  for (let round = 0; ; round++) {
    let remaining = budget;
    const pending: EngineActionCall[] = [];
    let failure: string | undefined;
    const plan = propose((call, base) => {
      const group = base ? [base, call] : [call];
      let price = 0;
      const missing: EngineActionCall[] = [];
      for (const action of group) {
        const result = checked.get(key(action));
        if (!result) missing.push(action);
        else if (!result.ok) {
          failure ??= describeEngineError([result]);
          return false;
        } else price += result.cost;
      }
      if (price > remaining) {
        failure = landscapeMessages.budgetTooLow(budget, price);
        return false;
      }
      if (missing.length) {
        if (round >= 8) return false;
        pending.push(...missing);
      }
      remaining -= price;
      return true;
    });
    if (!pending.length) {
      if (!plan.steps.length && failure) plan.missingReason = failure;
      return plan;
    }
    const { results } = await client.queryBatch(pending);
    results.forEach((result, i) => checked.set(key(pending[i]!), result));
  }
}
