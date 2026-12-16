import assert from "node:assert/strict";
import test from "node:test";
import { catalogCost, estimateTokens, TokenUsage } from "../packages/orchestrator/src/neuro/token-usage.ts";
import { getStableActions } from "../packages/orchestrator/src/director/schemas.ts";

test("catalog footprint, registration traffic and growing history are independent", () => {
  const usage = new TokenUsage();
  const actions = getStableActions();
  usage.setCatalog(actions);
  assert.equal(usage.snapshot().sent.total, 0);
  const cost = catalogCost(actions);
  assert.ok(cost.schemas > 0 && cost.descriptions > 0);
  assert.equal(cost.schemas + cost.descriptions + cost.other, cost.total);
  usage.record("actions/register", { actions });
  usage.record("actions/register", { actions: [actions[0]] });
  assert.equal(usage.snapshot().sent.total, cost.total + catalogCost(actions.slice(0, 1)).total);
  assert.deepEqual(usage.snapshot().catalog, cost);
  assert.equal(usage.historyTokens, 0);
  usage.record("context", { message: "🎢", silent: true });
  usage.record("action/result", { message: "12345", success: false });
  usage.record("actions/force", { query: "pick", state: "12345678" });
  assert.equal(usage.historyTokens, 6);
  assert.equal(estimateTokens(""), 0);
  assert.equal(usage.snapshot().sent.forces, 3);
  usage.setCatalog([]);
  assert.equal(usage.snapshot().catalog.total, 0);
  assert.equal(usage.snapshot().sent.registrations, 2);
});
