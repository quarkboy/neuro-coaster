import assert from "node:assert/strict";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { released, requireNative } from "../tests/helpers/motor-checks.ts";
import { AdCampaignType, ResearchCategoryBit } from "@neuro-coaster/protocol";
await withMotorSession(
  { agentId: "finance", agentName: "Finance", ipcPort: 21724, hostPort: 11724, userDir: "run/test-finance" },
  async (session) => {
    const { client, motor, engine, stage } = session;
    requireNative(session);
    // Start with a genuine mixed selection, then change funding without losing it.
    const priorities = ResearchCategoryBit.coasters | ResearchCategoryBit.thrill | ResearchCategoryBit.shops;
    const selected = await stage.performActions(
      [{ action: "parksetresearchfunding", args: { priorities, fundingAmount: 2 } }],
      true,
    );
    await released(session);
    assert.equal(selected.completedCount, 1);
    const before = await client.getSnapshot(),
      research = await client.getResearch();

    assert.equal(research.priorities.length, 3);
    const loanDeltaTenths = before.bankLoan >= 10000 ? -10000 : 10000;
    const researchFunding = research.funding === 2 ? 3 : 2;
    const [quote] = (
      await client.queryBatch([
        { action: "parkmarketing", args: { type: AdCampaignType.park_ads, item: 0, duration: 3 } },
      ])
    ).results;
    assert.ok(quote?.ok && quote.cost > 0);
    const mark = await motor.actionMark();
    const result = await engine.manageFinances({
      loanDeltaTenths,
      researchFunding,
      adCampaign: "park_ads",
      campaignWeeks: 3,
    });
    await released(session);
    const entries = await motor.actionsSince(mark);
    console.log(result.message);
    assert.deepEqual(
      entries.map((e) => [e.action, e.ok, e.cost]),
      [
        ["parksetloan", true, 0],
        ["parksetresearchfunding", true, 0],
        ["parkmarketing", true, quote.cost],
      ],
    );
    assert.equal(entries[0]!.args.value, before.bankLoan + loanDeltaTenths);
    assert.equal(entries[1]!.args.fundingAmount, researchFunding);
    assert.equal(entries[1]!.args.priorities, priorities);
    assert.ok(result.ok);
    assert.equal((await client.getSnapshot()).bankLoan, before.bankLoan + loanDeltaTenths);
    const after = await client.getResearch();
    assert.equal(after.funding, researchFunding);
    assert.deepEqual(after.priorities, research.priorities);
    const ad = entries.find((e) => e.action === "parkmarketing");
    assert.ok(ad?.ok);
    assert.equal(ad.args.type, AdCampaignType.park_ads);
    assert.equal(ad.args.duration, 3);
  },
);

await withMotorSession(
  {
    agentId: "admission",
    agentName: "Admission",
    ipcPort: 21726,
    hostPort: 11726,
    userDir: "run/test-admission",
    scenario: "Factory Capers.SC6",
  },
  async (session) => {
    const { motor, engine, client } = session;
    const parkEntryFeeTenths = (await client.getSnapshot()).entranceFee + 10;
    requireNative(session);
    const mark = await motor.actionMark();
    const result = await engine.manageFinances({ parkEntryFeeTenths });
    await released(session);
    assert.ok(result.ok, result.message);
    const entries = await motor.actionsSince(mark);
    console.log(entries);
    assert.equal(entries.length, 1);
    const [fee] = entries;
    assert.ok(fee?.ok && fee.action === "parksetentrancefee");
    assert.equal(fee.args.value, parkEntryFeeTenths);
    assert.equal(fee.cost, 0);
    assert.equal((await client.getSnapshot()).entranceFee, parkEntryFeeTenths);
  },
);

for (const food of [false, true]) {
  await withMotorSession(
    {
      agentId: "voucher",
      agentName: "Voucher",
      ipcPort: 21727,
      hostPort: 11727,
      userDir: "run/test-voucher",
      scenario: food ? "Bumbly Bazaar.SC6" : "Infernal Views.SC6",
    },
    async (session) => {
      const { motor, engine, client } = session;
      // Bumbly Bazaar's stall #7 sells star fruit drink, product 44, last in its menu.
      const ride = (await client.getRides()).find(r => r.status === "open" && (food ? r.id === 7 : r.classification === "ride"));
      assert.ok(ride);
      requireNative(session);
      const adCampaign = food ? "food_voucher" : "ride_voucher";
      const args = { type: AdCampaignType[adCampaign], item: food ? 44 : ride.id, duration: food ? 4 : 2 };
      const [quote] = (await client.queryBatch([{ action: "parkmarketing", args }])).results;
      assert.ok(quote?.ok && quote.cost > 0);
      const mark = await motor.actionMark();
      const result = await engine.manageFinances({ adCampaign, rideId: ride.id, campaignWeeks: args.duration });
      await released(session);
      assert.ok(result.ok, result.message);
      const actions = await motor.actionsSince(mark);
      console.log(actions);
      assert.equal(actions.length, 1);
      const [ad] = actions;
      assert.ok(ad?.ok && ad.action === "parkmarketing");
      assert.equal(ad.cost, quote.cost);
      for (const [key, value] of Object.entries(args)) assert.equal(ad.args[key], value);
      assert.equal(await motor.inspectWindow("new_campaign"), null);
    },
  );
}
