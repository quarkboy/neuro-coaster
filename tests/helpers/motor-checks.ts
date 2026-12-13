import assert from "node:assert/strict";
import { TileGrid } from "../../packages/orchestrator/src/world/tile-grid.ts";
import type { MotorTestSession } from "./motor-session.ts";

export async function freshGrid({ client }: MotorTestSession) {
  return TileGrid.fromMapResult(await client.getMapTiles());
}

export async function released({ motor, stage }: MotorTestSession) {
  await stage.settle();
  assert.equal(motor.captured, false);
  const state = await motor.uiState();
  assert.ok(state);
  assert.ok(!state.tool, JSON.stringify(state.tool));
}
export function requireNative({ client }: MotorTestSession) {
  client.executeBatch = async (calls) => assert.fail("Unexpected direct action " + JSON.stringify(calls[0]));
}
