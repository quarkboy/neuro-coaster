import assert from "node:assert/strict";
import test from "node:test";
import type { EngineActionCall, RideSummary } from "@neuro-coaster/protocol";
import { foodVouchers } from "../packages/orchestrator/src/world/food-vouchers.ts";
import type { LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import { manageFinances } from "../packages/orchestrator/src/director/live/management.ts";

const rides = [3, 4, 7, 3, 9].map((objectIndex, id) => ({
  id, status: id === 4 ? "closed" : "open", operation: { objectIndex },
})) as RideSummary[];
const objects = [44, 13, 0, 6].map((shopItem, i) => ({
  type: "ride", index: [3, 4, 7, 9][i]!, identifier: "stall", name: "stall", shopItem,
  shopItemSecondary: i === 1 ? 25 : 255,
}));

test("food campaign rows match open sellers in product order and exclude balloons", () => {
  const { stalls, menu } = foodVouchers(rides, objects);
  assert.deepEqual(menu, [13, 25, 44]);
  assert.deepEqual([...stalls], [[0, 44], [1, 13], [3, 44]]);
});

test("food vouchers target a product, never the stall ID or a default item", async () => {
  const edits: EngineActionCall[] = [];
  const ctx = {
    client: { getRides: async () => rides, getObjects: async () => ({ objects }) },
    scenes: {
      scene: (_name: string, run: () => unknown) => run(),
      act: async (calls: EngineActionCall[]) => {
        edits.push(...calls);
        return { results: calls.map(() => ({ ok: true })) };
      },
    },
  } as unknown as LiveContext;
  const advertise = (rideId?: number) => manageFinances(ctx, { adCampaign: "food_voucher", rideId });
  for (const id of [undefined, 2, 4, 99]) assert.equal((await advertise(id)).ok, false);
  assert.ok((await advertise(0)).ok);
  assert.deepEqual(edits, [{ action: "parkmarketing", args: { type: 3, item: 44, duration: 2 } }]);
});
