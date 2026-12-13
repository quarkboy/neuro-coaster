import assert from "node:assert/strict";
import { recordDirectActions, withMotorSession } from "../tests/helpers/motor-session.ts";

await withMotorSession(
  {
    agentId: "ride-service",
    agentName: "Service Test",
    ipcPort: 21709,
    hostPort: 11709,
    userDir: "run/test-ride-service",
    scenario: "Europe - Renovation.SC6",
  },
  async ({ client, engine }) => {
    const fallback = recordDirectActions(client);
    for (const req of [
      { ride_id: 1, action: "inspection", minutes: 10 },
      { ride_id: 1, action: "refurbish", max_cost_dollars: 500 },
      { ride_id: 2, action: "dispatch", dispatch: "balanced" },
      { ride_id: 3, action: "repair_exit", max_cost_dollars: 500 },
    ] as const) {
      const result = await engine.serviceRide(req);
      console.log(req, result, fallback);
      assert.ok(result.ok);
    }
    assert.deepEqual(fallback, []);
  },
);
