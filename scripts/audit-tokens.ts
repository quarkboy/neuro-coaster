import { registeredActions } from "../packages/orchestrator/src/director/action-catalog.ts";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";
import { catalogCost } from "../packages/orchestrator/src/neuro/token-usage.ts";

const actions = getStableActions({ chaosEnabled: true });
const park = registeredActions("PARK_DIRECTOR");
const builders = ["COASTER_BUILDER", "RIDE_BUILDER"] as const;
console.log("Estimated tokens (4 UTF-8 bytes per token), before scenario-specific filtering.");
console.table([
  { scope: "All definitions with chaos", ...catalogCost(actions) },
  { scope: "Park + placement", ...catalogCost(park) },
  { scope: "Park + placement with chaos", ...catalogCost(registeredActions("PARK_DIRECTOR", { chaosEnabled: true })) },
  ...builders.map(scope => ({ scope, ...catalogCost(registeredActions(scope)) })),
]);
console.log("Additional definition tokens sent per draft round trip (default settings).");
console.table(builders.map(scope => {
  const draft = registeredActions(scope);
  const enter = catalogCost(draft.filter(a => !park.some(b => a.name === b.name))).total;
  const leave = catalogCost(park.filter(a => !draft.some(b => a.name === b.name))).total;
  return { scope, enter, leave, total: enter + leave };
}));
console.table(actions.map(a => ({ name: a.name, ...catalogCost([a]) })).sort((a, b) => b.total - a.total));
