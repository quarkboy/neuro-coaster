import { CoasterDraftSession } from "../../packages/orchestrator/src/coaster/session.ts";
import { executeBuildPlan } from "../../packages/orchestrator/src/director/build-executor.ts";

type StartArgs = Parameters<typeof CoasterDraftSession.start>;

/** Starts a draft whose station goes through the normal build executor, as in the live director. */
export const startDraft = (deps: StartArgs[0], site: StartArgs[1], opts?: StartArgs[3]) =>
  CoasterDraftSession.start(deps, site, plan => executeBuildPlan(deps.client, plan, deps.stage), opts);
